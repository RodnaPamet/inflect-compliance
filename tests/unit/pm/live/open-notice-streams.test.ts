/**
 * The process-local registry of open change-notice streams (sub-phase 4.3a;
 * owner decisions 431 and 439): its caps and the shutdown sweep.
 *
 * Copied from inflect-compliance `tests/unit/agentic/open-run-streams.test.ts`
 * at 5528464fc54a8681956f3b9ce23ca9c075f0420e (BUSL-1.1) and adapted: a stream
 * carries its workspace and person, the sweep names its reason, and the caps
 * are new (PROVENANCE.md).
 *
 * Every assertion is about a way the obvious implementation goes wrong:
 *   - The sweep is bounded to the streams open when it began: a `Set`
 *     iterator visits an element added during the iteration.
 *   - A `close` that throws must not abandon the streams after it.
 *   - The sweep is idempotent: a second SIGTERM closes nothing twice.
 *   - A cap counts only what is open: an untracked stream frees its place.
  *
 * Copied from Islestone (`tests/unit/live/open-notice-streams.test.ts`) for the PM
 * module's copy (module map, F2d), same licensor.
 */
import {
    NOTICE_STREAM_CAPS,
    _resetOpenNoticeStreamsForTesting,
    closeOpenNoticeStreams,
    openNoticeStreamCount,
    openNoticeStreamsOf,
    streamCapRefusal,
    trackNoticeStream,
    untrackNoticeStream,
    workspacesWithOpenStreams,
    type OpenNoticeStream,
} from '@/lib/pm/live/open-notice-streams';

jest.mock('@/lib/observability/logger', () => ({
    logger: { info: jest.fn(), warn: jest.fn() },
}));

let seq = 0;
function stream(close: OpenNoticeStream['close'] = jest.fn(), tenantId = 't1', userId = 'u1'): OpenNoticeStream {
    return { id: `s${++seq}`, tenantId, userId, close };
}

beforeEach(() => {
    _resetOpenNoticeStreamsForTesting();
});

describe('open change-notice streams', () => {
    it('counts what is open, and nothing once a stream unregisters itself', () => {
        const a = stream();
        const b = stream();
        trackNoticeStream(a);
        trackNoticeStream(b);
        expect(openNoticeStreamCount()).toBe(2);

        untrackNoticeStream(a);
        expect(openNoticeStreamCount()).toBe(1);
        expect(a.close).not.toHaveBeenCalled();
    });

    it('tracking the same stream twice counts it once', () => {
        const a = stream();
        trackNoticeStream(a);
        trackNoticeStream(a);
        expect(openNoticeStreamCount()).toBe(1);
        untrackNoticeStream(a);
        expect(streamCapRefusal('t1', 'u1', { perPerson: 1, perWorkspace: 1, perProcess: 1 })).toBeNull();
    });

    it('closes EVERY stream with the reason, even though each untracks itself', () => {
        const closed: string[] = [];
        for (const name of ['a', 'b', 'c']) {
            const s: OpenNoticeStream = {
                id: name,
                tenantId: 't1',
                userId: 'u1',
                close: (reason) => {
                    closed.push(`${name}:${reason}`);
                    untrackNoticeStream(s);
                },
            };
            trackNoticeStream(s);
        }

        expect(closeOpenNoticeStreams()).toEqual({ closed: 3, failed: 0 });
        expect(closed).toEqual(['a:restart', 'b:restart', 'c:restart']);
        expect(openNoticeStreamCount()).toBe(0);
        expect(workspacesWithOpenStreams()).toEqual([]);
    });

    it('does not sweep a stream opened DURING the sweep', () => {
        const late = stream();
        trackNoticeStream(stream(() => trackNoticeStream(late)));

        expect(closeOpenNoticeStreams()).toEqual({ closed: 1, failed: 0 });
        expect(late.close).not.toHaveBeenCalled();
        expect(openNoticeStreamCount()).toBe(1);
    });

    it('a throwing close does not abandon the streams after it, and is counted', () => {
        const after = stream();
        trackNoticeStream(stream(() => { throw new Error('controller already detached'); }));
        trackNoticeStream(after);

        expect(closeOpenNoticeStreams()).toEqual({ closed: 1, failed: 1 });
        expect(after.close).toHaveBeenCalledTimes(1);
        // The thrower was untracked too: its place is free.
        expect(openNoticeStreamCount()).toBe(0);
    });

    it('a second sweep closes nothing: a repeated SIGTERM is not a double close', () => {
        const a = stream();
        trackNoticeStream(a);
        expect(closeOpenNoticeStreams()).toEqual({ closed: 1, failed: 0 });
        expect(closeOpenNoticeStreams()).toEqual({ closed: 0, failed: 0 });
        expect(a.close).toHaveBeenCalledTimes(1);
    });

    it('sweeping an empty registry is a no-op', () => {
        expect(closeOpenNoticeStreams()).toEqual({ closed: 0, failed: 0 });
    });

    it('untracking something never tracked is harmless', () => {
        untrackNoticeStream(stream());
        expect(openNoticeStreamCount()).toBe(0);
    });

    it('lists a workspace\'s streams oldest first, and no other workspace\'s', () => {
        const a = stream(jest.fn(), 't1', 'u1');
        const b = stream(jest.fn(), 't2', 'u1');
        const c = stream(jest.fn(), 't1', 'u2');
        [a, b, c].forEach(trackNoticeStream);
        expect(openNoticeStreamsOf('t1').map((s) => s.id)).toEqual([a.id, c.id]);
        expect(workspacesWithOpenStreams().sort()).toEqual(['t1', 't2']);
    });
});

describe('the stream caps (decision 431)', () => {
    it('are 10 per person per workspace, 500 per workspace and 2,000 per process', () => {
        expect(NOTICE_STREAM_CAPS).toEqual({ perPerson: 10, perWorkspace: 500, perProcess: 2_000 });
    });

    it('refuses the eleventh stream of one person in one workspace, and not the same person elsewhere', () => {
        for (let i = 0; i < 10; i++) {
            expect(streamCapRefusal('t1', 'u1')).toBeNull();
            trackNoticeStream(stream(jest.fn(), 't1', 'u1'));
        }
        expect(streamCapRefusal('t1', 'u1')).toBe('person');
        expect(streamCapRefusal('t2', 'u1')).toBeNull();
        expect(streamCapRefusal('t1', 'u2')).toBeNull();
    });

    it('refuses past the workspace\'s cap whoever asks, and frees a place when a stream closes', () => {
        const caps = { perPerson: 10, perWorkspace: 3, perProcess: 100 };
        const held = ['u1', 'u2', 'u3'].map((u) => stream(jest.fn(), 't1', u));
        held.forEach(trackNoticeStream);
        expect(streamCapRefusal('t1', 'u4', caps)).toBe('workspace');
        expect(streamCapRefusal('t2', 'u4', caps)).toBeNull();
        untrackNoticeStream(held[0]!);
        expect(streamCapRefusal('t1', 'u4', caps)).toBeNull();
    });

    it('refuses past the process\'s cap in any workspace, and names the widest cap first', () => {
        const caps = { perPerson: 1, perWorkspace: 1, perProcess: 2 };
        trackNoticeStream(stream(jest.fn(), 't1', 'u1'));
        trackNoticeStream(stream(jest.fn(), 't2', 'u1'));
        expect(streamCapRefusal('t3', 'u9', caps)).toBe('process');
        expect(streamCapRefusal('t1', 'u1', caps)).toBe('process');
    });
});
