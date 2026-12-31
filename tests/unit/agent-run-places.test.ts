/**
 * The worker's places for agent runs (launch gate H7): at most three of its five
 * hold one, a further run waits without a place and without a failed attempt, and
 * its turn comes however many newer ones ask.
 *
 * The queue's half (the job goes back with the token, and BullMQ reads that as
 * moved) is in `worker-queue-depth-reporting.test.ts`; that the reaper leaves a run
 * that waits, on real rows, in `run-lease-one-executor.test.ts`.
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';

import type { AgentRunTurn } from '@/app-layer/jobs/agent-run-places';

import { codeOf } from '../helpers/source-blocks';

const execute = jest.fn();
const noteRunWaits = jest.fn(async (..._a: unknown[]) => true);
jest.mock('@/app-layer/usecases/workflow-runs', () => ({ executeQueuedWorkflowRun: (...a: unknown[]) => execute(...a) }));
jest.mock('@/lib/agentic/run-lease', () => ({ noteRunWaits: (...a: unknown[]) => noteRunWaits(...a) }));

/** A worker that just started: the count is the process's own. */
type Places = typeof import('@/app-layer/jobs/agent-run-places');
let places: Places;
let executor: typeof import('@/app-layer/jobs/executor-registry').executorRegistry;
beforeEach(() => {
    jest.resetModules();
    jest.clearAllMocks();
    noteRunWaits.mockResolvedValue(true);
    places = require('@/app-layer/jobs/agent-run-places');
    executor = require('@/app-layer/jobs/executor-registry').executorRegistry;
});

const T0 = Date.UTC(2027, 2, 28, 10);
const got = (turn: AgentRunTurn) => {
    if (!('release' in turn)) throw new Error('was told to wait');
    return turn;
};
const told = (turn: AgentRunTurn) => ('waitMs' in turn ? turn.waitMs : 'a place');

describe('the places', () => {
    it('are three of the five the worker has', () => {
        const worker = codeOf(readFileSync(path.join(__dirname, '../../scripts/worker.ts'), 'utf8'));
        expect(places.AGENT_RUN_PLACES).toBe(3);
        expect(worker).toMatch(/^\s+concurrency: 5,$/m);
        for (const run of ['a', 'b', 'c']) got(places.takeAgentRunPlace(run, T0, T0));
        expect(told(places.takeAgentRunPlace('d', T0, T0))).toBe(30_000);
    });

    it('are given back once, however the run ended', () => {
        const [a] = ['a', 'b', 'c'].map((run) => got(places.takeAgentRunPlace(run, T0, T0)));
        a!.release();
        a!.release();
        got(places.takeAgentRunPlace('d', T0, T0));
        expect(told(places.takeAgentRunPlace('e', T0, T0))).toBe(30_000);
    });

    it('go to the run that waited longest, however many newer ones ask before it does', () => {
        let holders = ['a', 'b', 'c'].map((run) => got(places.takeAgentRunPlace(run, T0, T0)));
        // It asks again when it was told to; every five seconds a newer run asks, and a holder ends as often.
        let asksAt = T0 + 1_000 + (told(places.takeAgentRunPlace('old', T0 + 1_000, T0 + 1_000)) as number);
        for (let i = 0, now = T0 + 5_000; ; i += 1, now += 5_000) {
            if (i > 100) throw new Error('its turn never came');
            holders.shift()?.release();
            if (now >= asksAt) {
                got(places.takeAgentRunPlace('old', T0 + 1_000, now));
                break;
            }
            const turn = places.takeAgentRunPlace(`new-${i}`, now, now);
            if ('release' in turn) holders = [...holders, turn];
            // One place is always kept for it, so it never finds all three taken by newer ones.
            expect(holders.length).toBeLessThan(3);
        }
    });

    it('are asked for less often the further back a run stands, and at least twice in the hour the reaper gives a silent one', () => {
        for (const run of ['a', 'b', 'c']) got(places.takeAgentRunPlace(run, T0, T0));
        const waits = Array.from({ length: 200 }, (_, i) => told(places.takeAgentRunPlace(`w${i}`, T0 + i + 1, T0 + 1_000)) as number);
        expect(waits.slice(0, 3)).toEqual([30_000, 60_000, 90_000]);
        expect(Math.max(...waits)).toBe(30 * 60_000);
        // Two hundred that wait take far less than the fifty jobs a minute the worker reads for everybody.
        expect(waits.reduce((sum, ms) => sum + 60_000 / ms, 0)).toBeLessThan(20);
    });

    it('are kept for no run that does not come back', () => {
        const holders = ['a', 'b', 'c'].map((run) => got(places.takeAgentRunPlace(run, T0, T0)));
        places.takeAgentRunPlace('gone', T0 + 1, T0 + 1);
        for (const one of holders.slice(0, 2)) one.release();
        got(places.takeAgentRunPlace('d', T0 + 2, T0 + 2));
        // One place is free and it is owed to the run that waits.
        expect(told(places.takeAgentRunPlace('e', T0 + 3, T0 + 3))).toBe(60_000);
        got(places.takeAgentRunPlace('e', T0 + 3, T0 + 20 * 60_000));
    });
});

describe('agent-run-execute', () => {
    const job = (i: number, over: object = {}) => ({ tenantId: 't', runId: `r${i}`, segment: T0 + i, ...over });
    const run = (payload: object) => executor.execute('agent-run-execute', payload as never);

    it('of five at once executes three; the others are put back, neither failed nor tried, with their hour untouched', async () => {
        const ends: Array<() => void> = [];
        execute.mockImplementation(() => new Promise((resolve) => ends.push(() => resolve({ status: 'COMPLETED', stepFailures: 0 }))));
        const working = [0, 1, 2].map((i) => run(job(i)));
        await new Promise((resolve) => setImmediate(resolve));
        const first = await run(job(3));
        const resumed = await run(job(4, { clockBase: T0 + 500 }));
        expect(execute).toHaveBeenCalledTimes(3);
        expect(first).toMatchObject({ success: true, itemsActioned: 0, itemsSkipped: 1, putBackMs: 30_000, putBackWith: { clockBase: T0 + 3 + 30_000 } });
        expect(resumed).toMatchObject({ putBackMs: 60_000, putBackWith: { clockBase: T0 + 500 + 60_000 } });
        // Each said that it is alive.
        expect(noteRunWaits.mock.calls).toEqual([['t', 'r3'], ['t', 'r4']]);

        ends[0]!();
        await working[0];
        // As the queue brings it back: with the clock it was given.
        const again = run(job(3, { clockBase: T0 + 3 + 30_000 }));
        await new Promise((resolve) => setImmediate(resolve));
        expect(execute).toHaveBeenLastCalledWith('t', 'r3', { clockBase: T0 + 3 + 30_000, segment: T0 + 3, pausedAt: undefined });
        ends.forEach((end) => end());
        expect(await again).toMatchObject({ success: true, itemsActioned: 1 });
        await Promise.all(working);
    });

    it('gives its place back when the run throws', async () => {
        execute.mockRejectedValue(new Error('the database is away'));
        for (let i = 0; i < 6; i += 1) expect(await run(job(i))).toMatchObject({ success: false });
        expect(execute).toHaveBeenCalledTimes(6);
    });

    it('does not wait for a run that was stopped meanwhile, and owes it nothing', async () => {
        for (const id of ['a', 'b', 'c']) got(places.takeAgentRunPlace(id, T0));
        noteRunWaits.mockResolvedValueOnce(false);
        const stopped = await run(job(1));
        expect(stopped).toMatchObject({ success: true, itemsSkipped: 1 });
        expect(stopped).not.toHaveProperty('putBackMs');
        expect(await run(job(2))).toMatchObject({ putBackMs: 30_000 });
    });

    it('moves no clock of a job that names none: it stays measured from the run\'s start', async () => {
        for (const id of ['a', 'b', 'c']) got(places.takeAgentRunPlace(id, T0));
        expect(await run({ tenantId: 't', runId: 'r' })).toMatchObject({ putBackMs: 30_000, putBackWith: { clockBase: undefined } });
    });
});
