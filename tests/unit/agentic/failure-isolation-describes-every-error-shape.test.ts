/**
 * How a fan-out describes the errors it catches: a context-integrity break and
 * a declared fatal halt by their code, a nameless Error keeps a kind, a thrown
 * primitive is never fatal, and a fan-out with no failure sink still halts.
 */
import {
    AgenticFatalError,
    describeFailure,
    isAgenticFatal,
    isolateEach,
} from '@/lib/agentic/failure-isolation';
import { ContextIntegrityError } from '@/lib/agentic/context-integrity';

describe('AgenticFatalError', () => {
    it('writes a default message naming its code when none is given', () => {
        const err = new AgenticFatalError('KILL_ENGAGED');
        expect(err.message).toBe('agentic run halted: KILL_ENGAGED');
        expect(err.code).toBe('KILL_ENGAGED');
        expect(err.agenticFatal).toBe(true);
    });

    it('keeps a message it is given', () => {
        expect(new AgenticFatalError('KILL_ENGAGED', 'stopped by Maria').message).toBe('stopped by Maria');
    });
});

describe('isAgenticFatal', () => {
    it('treats a context-integrity break as fatal', () => {
        expect(isAgenticFatal(new ContextIntegrityError('CONTEXT_CHAIN_BROKEN'))).toBe(true);
    });

    it('never treats a thrown primitive or null as fatal', () => {
        expect(isAgenticFatal('boom')).toBe(false);
        expect(isAgenticFatal(42)).toBe(false);
        expect(isAgenticFatal(null)).toBe(false);
        expect(isAgenticFatal(undefined)).toBe(false);
    });

    it('reads the brand off a plain object, and only a literal true', () => {
        expect(isAgenticFatal({ agenticFatal: true })).toBe(true);
        expect(isAgenticFatal({ agenticFatal: 'yes' })).toBe(false);
    });
});

describe('describeFailure', () => {
    it('names a context-integrity break by its code and marks it fatal', () => {
        const failure = describeFailure('run-1', new ContextIntegrityError('CONTEXT_UNSEALED'));
        expect(failure).toEqual(expect.objectContaining({ key: 'run-1', kind: 'CONTEXT_UNSEALED', fatal: true }));
        expect(failure.digest).toMatch(/^[0-9a-f]{16}$/);
    });

    it('falls back to "Error" for an Error whose name was cleared', () => {
        const err = new Error('secret detail from Petar');
        err.name = '';
        const failure = describeFailure('m', err);
        expect(failure.kind).toBe('Error');
        expect(failure.fatal).toBe(false);
    });

    it('describes a thrown string as an unknown error, digesting its text', () => {
        const a = describeFailure('m', 'boom');
        const b = describeFailure('m', 'boom');
        const c = describeFailure('m', 'other');
        expect(a.kind).toBe('UnknownError');
        expect(a.digest).toBe(b.digest);
        expect(a.digest).not.toBe(c.digest);
        expect(JSON.stringify(a)).not.toContain('boom');
    });
});

describe('isolateEach without a failure sink', () => {
    it('isolates an ordinary failure and halts on a fatal one', async () => {
        const outcome = await isolateEach(
            ['a', 'b', 'c', 'd'],
            (m) => m,
            async (m) => {
                if (m === 'b') throw new Error('one member broke');
                if (m === 'c') throw new ContextIntegrityError('CONTEXT_CHAIN_BROKEN');
                return m.toUpperCase();
            },
        );
        expect(outcome.attempted).toBe(3);
        expect(outcome.succeeded).toBe(1);
        expect(outcome.failed).toBe(1);
        expect(outcome.unattempted).toBe(1);
        expect(outcome.results).toEqual(['A']);
        expect(outcome.halted).toEqual(expect.objectContaining({ key: 'c', kind: 'CONTEXT_CHAIN_BROKEN', fatal: true }));
    });
});
