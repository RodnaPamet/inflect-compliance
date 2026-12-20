/**
 * THE RUN LEASE's decisions, apart from the database (#5854 finding 2).
 *
 * The integration suite proves the SQL: one claimant wins, a fence holds. This
 * suite drives the logic around it with the statements answered by hand: how
 * a refused claimant watches the holder and decides between "alive" and
 * "dead", how the renewal loop behaves when a renewal hangs, fails or loses
 * the run, and where a lost run has gone. Each answer the database could give
 * is given here, including the ones a live database rarely produces in a test
 * (a row that vanished, a holder with no expiry).
 */

const mockExecuteRaw = jest.fn();
const mockQueryRaw = jest.fn();

jest.mock('@/lib/db-context', () => ({
    withTenantDb: (_tenantId: string, fn: (db: unknown) => unknown) =>
        fn({ $executeRaw: mockExecuteRaw, $queryRaw: mockQueryRaw }),
}));

const mockWarn = jest.fn();
jest.mock('@/lib/observability/logger', () => ({
    logger: { warn: (...args: unknown[]) => mockWarn(...args), info: jest.fn(), error: jest.fn(), debug: jest.fn() },
}));

import type { PrismaTx } from '@/lib/db-context';
import {
    RUN_LEASE_MAX_HOLD_MS,
    RUN_LEASE_TIMING,
    RunLeaseLostError,
    claimRunLease,
    holdsRunLeaseInTx,
    keepRunLease,
    lostRunDestination,
    releaseRunLease,
    renewRunLease,
    runLeaseLost,
} from '@/lib/agentic/run-lease';
import { makeRequestContext } from '../../helpers/make-context';

const T = 'tenant-1';
const RUN = 'run-1';

/** One read of the lease, as the SELECT would return it. */
function leaseRow(over: { status?: string; leaseHolder?: string | null; leaseExpiresAt?: Date | null; dbNow?: Date }) {
    return [
        {
            status: over.status ?? 'RUNNING',
            leaseHolder: over.leaseHolder === undefined ? 'holder-a' : over.leaseHolder,
            leaseExpiresAt: over.leaseExpiresAt === undefined ? new Date('2026-12-20T10:01:00Z') : over.leaseExpiresAt,
            dbNow: over.dbNow ?? new Date('2026-12-20T10:00:00Z'),
        },
    ];
}

const noWait = () => Promise.resolve();
const FAST = { ttlMs: 40, renewMs: 10 };

beforeEach(() => {
    mockExecuteRaw.mockReset();
    mockQueryRaw.mockReset();
    mockWarn.mockReset();
});

describe('claimRunLease', () => {
    it('takes a run nobody holds at once, with the deployment timing when none is given', async () => {
        mockExecuteRaw.mockResolvedValueOnce(1);
        const claim = await claimRunLease(T, RUN);
        expect('token' in claim && claim.token).toMatch(/^[0-9a-f-]{36}$/);
        expect(mockExecuteRaw).toHaveBeenCalledTimes(1);
        expect(mockQueryRaw).not.toHaveBeenCalled();
        // The TTL bound into the claim is the deployment's sixty seconds.
        expect(mockExecuteRaw.mock.calls[0]).toContain(RUN_LEASE_TIMING.ttlMs);
    });

    it('two claims never share a token', async () => {
        mockExecuteRaw.mockResolvedValue(1);
        const a = await claimRunLease(T, RUN, { sleep: noWait });
        const b = await claimRunLease(T, RUN, { sleep: noWait });
        expect('token' in a && 'token' in b && a.token !== b.token).toBe(true);
    });

    it('a run whose row is gone is NOT_RUNNING, and nothing is watched', async () => {
        mockExecuteRaw.mockResolvedValueOnce(0);
        mockQueryRaw.mockResolvedValueOnce([]);
        const sleep = jest.fn(noWait);
        expect(await claimRunLease(T, RUN, { sleep })).toEqual({ refused: 'NOT_RUNNING' });
        expect(sleep).not.toHaveBeenCalled();
    });

    it('a run that is not RUNNING when first refused is NOT_RUNNING', async () => {
        mockExecuteRaw.mockResolvedValueOnce(0);
        mockQueryRaw.mockResolvedValueOnce(leaseRow({ status: 'PAUSED' }));
        expect(await claimRunLease(T, RUN, { sleep: noWait })).toEqual({ refused: 'NOT_RUNNING' });
    });

    it('a run that settles while the claimant watches is NOT_RUNNING', async () => {
        mockExecuteRaw.mockResolvedValue(0);
        mockQueryRaw
            .mockResolvedValueOnce(leaseRow({}))
            .mockResolvedValueOnce(leaseRow({ status: 'COMPLETED' }));
        expect(await claimRunLease(T, RUN, { timing: FAST, sleep: noWait })).toEqual({ refused: 'NOT_RUNNING' });
    });

    it('a holder that renews while the claimant watches is alive: LEASE_HELD', async () => {
        mockExecuteRaw.mockResolvedValue(0);
        mockQueryRaw
            .mockResolvedValueOnce(leaseRow({ leaseExpiresAt: new Date('2026-12-20T10:01:00Z') }))
            .mockResolvedValueOnce(leaseRow({ leaseExpiresAt: new Date('2026-12-20T10:01:15Z') }));
        expect(await claimRunLease(T, RUN, { timing: FAST, sleep: noWait })).toEqual({ refused: 'LEASE_HELD' });
    });

    it('a third worker taking the run while the claimant watches is LEASE_HELD', async () => {
        mockExecuteRaw.mockResolvedValue(0);
        mockQueryRaw
            .mockResolvedValueOnce(leaseRow({ leaseHolder: 'holder-a' }))
            .mockResolvedValueOnce(leaseRow({ leaseHolder: 'holder-c' }));
        expect(await claimRunLease(T, RUN, { timing: FAST, sleep: noWait })).toEqual({ refused: 'LEASE_HELD' });
    });

    it('a holder that lets its lease lapse is taken over by the watcher', async () => {
        mockExecuteRaw.mockResolvedValueOnce(0).mockResolvedValueOnce(1);
        mockQueryRaw.mockResolvedValueOnce(leaseRow({}));
        const claim = await claimRunLease(T, RUN, { timing: FAST, sleep: noWait });
        expect('token' in claim).toBe(true);
        expect(mockExecuteRaw).toHaveBeenCalledTimes(2);
    });

    it('a holder with no expiry that neither renews nor lapses is watched for one renewal, then LEASE_HELD', async () => {
        mockExecuteRaw.mockResolvedValue(0);
        // Neither read carries an expiry: nothing moved, so it is not "renewed",
        // and the watch ends at its deadline rather than at a renewal.
        mockQueryRaw.mockResolvedValue(leaseRow({ leaseExpiresAt: null }));
        const claim = await claimRunLease(T, RUN, { timing: FAST });
        expect(claim).toEqual({ refused: 'LEASE_HELD' });
        expect(mockQueryRaw.mock.calls.length).toBeGreaterThanOrEqual(2);
    });

    it('a holder whose expiry was cleared while watched has not renewed', async () => {
        mockExecuteRaw.mockResolvedValue(0);
        mockQueryRaw
            .mockResolvedValueOnce(leaseRow({ leaseExpiresAt: new Date('2026-12-20T10:00:00.020Z') }))
            .mockResolvedValue(leaseRow({ leaseExpiresAt: null }));
        expect(await claimRunLease(T, RUN, { timing: FAST, sleep: noWait })).toEqual({ refused: 'LEASE_HELD' });
    });
});

describe('renewRunLease and releaseRunLease', () => {
    it('renews with the deployment TTL by default, and says whether the token still held the run', async () => {
        mockExecuteRaw.mockResolvedValueOnce(1).mockResolvedValueOnce(0);
        expect(await renewRunLease(T, RUN, 'tok')).toBe(true);
        expect(mockExecuteRaw.mock.calls[0]).toContain(RUN_LEASE_TIMING.ttlMs);
        expect(await renewRunLease(T, RUN, 'tok', 5_000)).toBe(false);
        expect(mockExecuteRaw.mock.calls[1]).toContain(5_000);
    });

    it('releasing names the token, so a lost holder cannot free its successor', async () => {
        mockExecuteRaw.mockResolvedValueOnce(0);
        await releaseRunLease(T, RUN, 'tok');
        expect(mockExecuteRaw.mock.calls[0]).toContain('tok');
    });
});

describe('keepRunLease', () => {
    beforeEach(() => jest.useFakeTimers());
    afterEach(() => jest.useRealTimers());

    it('renews at each interval until stopped', async () => {
        mockExecuteRaw.mockResolvedValue(1);
        const keep = keepRunLease(T, RUN, 'tok', FAST);
        await jest.advanceTimersByTimeAsync(FAST.renewMs * 3);
        expect(mockExecuteRaw).toHaveBeenCalledTimes(3);
        keep.stop();
        await jest.advanceTimersByTimeAsync(FAST.renewMs * 3);
        expect(mockExecuteRaw).toHaveBeenCalledTimes(3);
    });

    it('stops renewing once the token no longer holds the run', async () => {
        mockExecuteRaw.mockResolvedValue(0);
        const keep = keepRunLease(T, RUN, 'tok', FAST);
        await jest.advanceTimersByTimeAsync(FAST.renewMs * 4);
        expect(mockExecuteRaw).toHaveBeenCalledTimes(1);
        keep.stop();
    });

    it('never starts a second renewal while one is still waiting on the database', async () => {
        let answer: (n: number) => void = () => undefined;
        mockExecuteRaw.mockImplementationOnce(() => new Promise<number>((resolve) => (answer = resolve)));
        mockExecuteRaw.mockResolvedValue(1);
        const keep = keepRunLease(T, RUN, 'tok', FAST);
        await jest.advanceTimersByTimeAsync(FAST.renewMs * 3);
        expect(mockExecuteRaw).toHaveBeenCalledTimes(1);
        answer(1);
        await jest.advanceTimersByTimeAsync(FAST.renewMs);
        expect(mockExecuteRaw).toHaveBeenCalledTimes(2);
        keep.stop();
    });

    it('a renewal that throws is logged with its message and retried at the next tick', async () => {
        mockExecuteRaw.mockRejectedValueOnce(new Error('connection reset')).mockResolvedValue(1);
        const keep = keepRunLease(T, RUN, 'tok', FAST);
        await jest.advanceTimersByTimeAsync(FAST.renewMs);
        expect(mockWarn).toHaveBeenCalledWith(
            expect.stringContaining('renewal failed'),
            expect.objectContaining({ runId: RUN, error: 'connection reset' }),
        );
        await jest.advanceTimersByTimeAsync(FAST.renewMs);
        expect(mockExecuteRaw).toHaveBeenCalledTimes(2);
        keep.stop();
    });

    it('a renewal that throws something other than an Error is logged without its value', async () => {
        mockExecuteRaw.mockRejectedValueOnce('tok-secret-value').mockResolvedValue(1);
        const keep = keepRunLease(T, RUN, 'tok', FAST);
        await jest.advanceTimersByTimeAsync(FAST.renewMs);
        expect(mockWarn).toHaveBeenCalledWith(
            expect.stringContaining('renewal failed'),
            expect.objectContaining({ error: 'a non-Error value was thrown' }),
        );
        expect(JSON.stringify(mockWarn.mock.calls)).not.toContain('tok-secret-value');
        keep.stop();
    });

    it('stops renewing, and says so, once held past the wall clock and the reaper grace', async () => {
        mockExecuteRaw.mockResolvedValue(1);
        const keep = keepRunLease(T, RUN, 'tok', { ttlMs: 60_000, renewMs: RUN_LEASE_MAX_HOLD_MS + 1 });
        await jest.advanceTimersByTimeAsync(RUN_LEASE_MAX_HOLD_MS + 1);
        expect(mockExecuteRaw).not.toHaveBeenCalled();
        expect(mockWarn).toHaveBeenCalledWith(
            expect.stringContaining('renewal stopped'),
            expect.objectContaining({ runId: RUN }),
        );
        await jest.advanceTimersByTimeAsync(RUN_LEASE_MAX_HOLD_MS + 1);
        expect(mockExecuteRaw).not.toHaveBeenCalled();
        keep.stop();
    });

    it('works where the runtime hands back a timer with no unref', () => {
        const spy = jest.spyOn(global, 'setInterval').mockReturnValue(42 as unknown as ReturnType<typeof setInterval>);
        const clear = jest.spyOn(global, 'clearInterval');
        try {
            const keep = keepRunLease(T, RUN, 'tok', FAST);
            keep.stop();
            expect(clear).toHaveBeenCalledWith(42);
        } finally {
            spy.mockRestore();
            clear.mockRestore();
        }
    });
});

describe('runLeaseLost', () => {
    const held = { ...makeRequestContext('ADMIN'), runLeaseToken: 'tok' };

    it('a context with no lease never loses anything, and reads nothing', () => {
        expect(runLeaseLost(makeRequestContext('ADMIN'), { leaseHolder: 'other' })).toBe(false);
        expect(runLeaseLost(makeRequestContext('ADMIN'), null)).toBe(false);
    });

    it('a holder whose row still names it has not lost the run', () => {
        expect(runLeaseLost(held, { leaseHolder: 'tok' })).toBe(false);
    });

    it('a row naming somebody else, nobody, or no row at all is a lost run', () => {
        expect(runLeaseLost(held, { leaseHolder: 'other' })).toBe(true);
        expect(runLeaseLost(held, { leaseHolder: null })).toBe(true);
        expect(runLeaseLost(held, null)).toBe(true);
        expect(runLeaseLost(held, undefined)).toBe(true);
    });
});

describe('lostRunDestination', () => {
    const held = { ...makeRequestContext('ADMIN'), runLeaseToken: 'tok' };

    it('a context with no lease asks nothing', async () => {
        expect(await lostRunDestination(makeRequestContext('ADMIN'), RUN)).toBeNull();
        expect(mockQueryRaw).not.toHaveBeenCalled();
    });

    it('a row that still names this token has not been lost', async () => {
        mockQueryRaw.mockResolvedValueOnce(leaseRow({ leaseHolder: 'tok' }));
        expect(await lostRunDestination(held, RUN)).toBeNull();
    });

    it('another holder is the SUCCESSOR', async () => {
        mockQueryRaw.mockResolvedValueOnce(leaseRow({ leaseHolder: 'other' }));
        expect(await lostRunDestination(held, RUN)).toBe('SUCCESSOR');
    });

    it('nobody holding a PAUSED or resumed run CONTINUES', async () => {
        mockQueryRaw.mockResolvedValueOnce(leaseRow({ status: 'PAUSED', leaseHolder: null }));
        expect(await lostRunDestination(held, RUN)).toBe('CONTINUES');
        mockQueryRaw.mockResolvedValueOnce(leaseRow({ status: 'RUNNING', leaseHolder: null }));
        expect(await lostRunDestination(held, RUN)).toBe('CONTINUES');
    });

    it('nobody holding an ABORTED or FAILED run is STOPPED', async () => {
        mockQueryRaw.mockResolvedValueOnce(leaseRow({ status: 'ABORTED', leaseHolder: null }));
        expect(await lostRunDestination(held, RUN)).toBe('STOPPED');
        mockQueryRaw.mockResolvedValueOnce(leaseRow({ status: 'FAILED', leaseHolder: null }));
        expect(await lostRunDestination(held, RUN)).toBe('STOPPED');
    });

    it('a run whose row is gone is STOPPED: nothing will continue it', async () => {
        mockQueryRaw.mockResolvedValueOnce([]);
        expect(await lostRunDestination(held, RUN)).toBe('STOPPED');
    });
});

describe('holdsRunLeaseInTx', () => {
    function tx(rows: Array<{ id: string }>) {
        const queryRaw = jest.fn().mockResolvedValue(rows);
        return { db: { $queryRaw: queryRaw } as unknown as PrismaTx, queryRaw };
    }

    it('a context with no lease has nothing to fence and reads nothing', async () => {
        const { db, queryRaw } = tx([]);
        expect(await holdsRunLeaseInTx(db, makeRequestContext('ADMIN'), RUN)).toBe(true);
        expect(queryRaw).not.toHaveBeenCalled();
    });

    it('holds only while the locked row still names the token', async () => {
        const held = { ...makeRequestContext('ADMIN'), runLeaseToken: 'tok' };
        expect(await holdsRunLeaseInTx(tx([{ id: RUN }]).db, held, RUN)).toBe(true);
        expect(await holdsRunLeaseInTx(tx([]).db, held, RUN)).toBe(false);
    });
});

describe('RunLeaseLostError', () => {
    it('names the run and says nothing more was written', () => {
        const err = new RunLeaseLostError(RUN);
        expect(err.name).toBe('RunLeaseLostError');
        expect(err.message).toBe(
            `run_lease_lost: another worker holds run ${RUN}, so this attempt stopped and wrote nothing more.`,
        );
    });
});
