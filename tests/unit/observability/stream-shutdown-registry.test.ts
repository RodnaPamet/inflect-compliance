/**
 * The registered stream closers the shutdown calls (Islestone module map,
 * F2d; `src/lib/observability/stream-shutdown-registry.ts`): every closer is
 * called once, one that throws never skips the rest, and registering a name
 * again replaces its closer.
 */
jest.mock('@/lib/observability/logger', () => ({ logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn() } }));

import { _resetStreamClosersForTesting, closeRegisteredStreams, registerStreamCloser } from '@/lib/observability/stream-shutdown-registry';

beforeEach(() => _resetStreamClosersForTesting());

describe('the registered stream closers', () => {
    it('calls each closer and answers what each closed', () => {
        registerStreamCloser('a', () => ({ closed: 2 }));
        registerStreamCloser('b', () => ({ closed: 0 }));
        expect(closeRegisteredStreams()).toEqual({ a: 2, b: 0 });
    });

    it('a closer that throws counts nothing and never skips the next', () => {
        const after = jest.fn(() => ({ closed: 1 }));
        registerStreamCloser('broken', () => {
            throw new Error('boom');
        });
        registerStreamCloser('after', after);
        expect(closeRegisteredStreams()).toEqual({ broken: 0, after: 1 });
        expect(after).toHaveBeenCalledTimes(1);
    });

    it('registering a name again replaces its closer (a reloaded module)', () => {
        const first = jest.fn(() => ({ closed: 1 }));
        registerStreamCloser('pm', first);
        registerStreamCloser('pm', () => ({ closed: 3 }));
        expect(closeRegisteredStreams()).toEqual({ pm: 3 });
        expect(first).not.toHaveBeenCalled();
    });
});
