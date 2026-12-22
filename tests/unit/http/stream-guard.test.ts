/**
 * An open stream follows the authority that opened it.
 *
 * The timing half of the rule, on a fake clock: when the question is asked,
 * what waits for the answer, and what an answer of "no", of nothing, and of old
 * age each do. What is ASKED is proved against a real database in
 * `tests/integration/open-stream-authority.test.ts`.
 */
import {
    guardStream,
    STREAM_LIFETIME_MS,
    STREAM_RECHECK_INTERVAL_MS,
    STREAM_VERDICT_MS,
    type StreamEndReason,
} from '@/lib/http/stream-guard';

const stillAllowed = jest.fn<Promise<boolean>, []>();
let ended: StreamEndReason[];
let written: string[];

const open = () => guardStream({ stillAllowed, stream: 'test', onEnd: (reason) => ended.push(reason) });
const write = (what: string) => () => void written.push(what);

beforeEach(() => {
    jest.useFakeTimers();
    stillAllowed.mockReset().mockResolvedValue(true);
    ended = [];
    written = [];
});

afterEach(() => {
    jest.useRealTimers();
});

describe('what is delivered', () => {
    it('goes out at once while the last answer stands, with no question', () => {
        const guard = open();
        guard.deliver(write('a'));
        expect(written).toEqual(['a']);
        expect(stillAllowed).not.toHaveBeenCalled();
        guard.stop();
    });

    it('waits for a new answer once the last one is old, and a burst shares it, in order', async () => {
        const guard = open();
        jest.setSystemTime(Date.now() + STREAM_VERDICT_MS);

        guard.deliver(write('a'));
        guard.deliver(write('b'));
        expect(written).toEqual([]);
        await guard.settled();
        guard.deliver(write('c'));

        expect(written).toEqual(['a', 'b', 'c']);
        expect(stillAllowed).toHaveBeenCalledTimes(1);
        guard.stop();
    });

    it('is dropped on a refusal, which ends the stream once', async () => {
        const guard = open();
        jest.setSystemTime(Date.now() + STREAM_VERDICT_MS);
        stillAllowed.mockResolvedValue(false);

        guard.deliver(write('a'));
        guard.deliver(write('b'));
        await guard.settled();
        guard.deliver(write('c'));

        expect(written).toEqual([]);
        expect(ended).toEqual(['refused']);
        expect(await guard.admitted()).toBe(false);
        expect(jest.getTimerCount()).toBe(0);
    });

    it('is dropped when the question cannot be answered, which ends the stream too', async () => {
        const guard = open();
        jest.setSystemTime(Date.now() + STREAM_VERDICT_MS);
        stillAllowed.mockRejectedValue(new Error('connection refused'));

        guard.deliver(write('a'));
        await guard.settled();

        expect(written).toEqual([]);
        expect(ended).toEqual(['unverified']);
        expect(jest.getTimerCount()).toBe(0);
    });

    it('is dropped when the stream is over before the answer comes', async () => {
        const guard = open();
        jest.setSystemTime(Date.now() + STREAM_VERDICT_MS);

        guard.deliver(write('a'));
        guard.stop();
        await guard.settled();

        expect(written).toEqual([]);
        expect(ended).toEqual([]);
    });

    it('an answer is as old as its question, not as its reply', async () => {
        const guard = open();
        jest.setSystemTime(Date.now() + STREAM_VERDICT_MS);
        // The reply takes the whole of the time an answer stands for.
        stillAllowed.mockImplementationOnce(async () => {
            jest.setSystemTime(Date.now() + STREAM_VERDICT_MS);
            return true;
        });

        expect(await guard.admitted()).toBe(true);
        expect(await guard.admitted()).toBe(true);

        expect(stillAllowed).toHaveBeenCalledTimes(2);
        guard.stop();
    });
});

describe('a stream with nothing to deliver', () => {
    it('is asked about once an interval, and ended on the first refusal', async () => {
        open();
        await jest.advanceTimersByTimeAsync(3 * STREAM_RECHECK_INTERVAL_MS);
        expect(stillAllowed).toHaveBeenCalledTimes(3);
        expect(ended).toEqual([]);

        stillAllowed.mockResolvedValue(false);
        await jest.advanceTimersByTimeAsync(STREAM_RECHECK_INTERVAL_MS);

        expect(ended).toEqual(['refused']);
        expect(jest.getTimerCount()).toBe(0);
    });

    it('ends at its lifetime although its reader is still allowed', async () => {
        open();
        await jest.advanceTimersByTimeAsync(STREAM_LIFETIME_MS - 1);
        expect(ended).toEqual([]);
        await jest.advanceTimersByTimeAsync(1);

        expect(ended).toEqual(['expired']);
        expect(jest.getTimerCount()).toBe(0);
    });
});

it('stopping is final, and may be said more than once', async () => {
    const guard = open();
    guard.stop();
    guard.stop();
    guard.deliver(write('a'));
    await jest.advanceTimersByTimeAsync(STREAM_LIFETIME_MS);

    expect(written).toEqual([]);
    expect(ended).toEqual([]);
    expect(stillAllowed).not.toHaveBeenCalled();
    expect(jest.getTimerCount()).toBe(0);
});
