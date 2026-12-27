/**
 * `traceRepository` when the wrapped call throws something that is not an
 * `Error` (a string, a plain object): the error metric is labelled `unknown`,
 * the span status carries its code if it has one and never the value (#6816), no
 * exception is recorded on the span (there is none to record), and the thrown value
 * reaches the caller as is.
 */
import { jest } from '@jest/globals';

const mockSpan = {
    setAttributes: jest.fn(),
    setAttribute: jest.fn(),
    setStatus: jest.fn(),
    recordException: jest.fn(),
    end: jest.fn(),
};

jest.mock('@/lib/observability/tracing', () => ({
    getTracer: () => ({
        startActiveSpan: async (_name: string, fn: (span: typeof mockSpan) => Promise<unknown>) => fn(mockSpan),
    }),
}));

const mockErrorsAdd = jest.fn();
const mockCallsAdd = jest.fn();

jest.mock('@/lib/observability/metrics', () => ({
    getRepositoryDurationHistogram: () => ({ record: jest.fn() }),
    getRepositoryCallCounter: () => ({ add: mockCallsAdd }),
    getRepositoryErrorCounter: () => ({ add: mockErrorsAdd }),
    getRepositoryResultCountHistogram: () => ({ record: jest.fn() }),
}));

import { SpanStatusCode } from '@opentelemetry/api';
import { traceRepository } from '@/lib/observability/repository-tracing';
import { makeRequestContext } from '../../helpers/make-context';

const ctx = makeRequestContext('EDITOR', { tenantId: 'tenant-abc', userId: 'user-1' });

beforeEach(() => {
    jest.clearAllMocks();
});

describe('traceRepository with a thrown non-Error value', () => {
    it('labels the error metric unknown, keeps the value out of the span, and rethrows it unchanged', async () => {
        await expect(
            traceRepository('risk.list', ctx, async () => {
                throw 'connection reset';
            }),
        ).rejects.toBe('connection reset');

        expect(mockErrorsAdd).toHaveBeenCalledWith(1, { 'repo.method': 'risk.list', 'error.type': 'unknown' });
        expect(mockCallsAdd).toHaveBeenCalledWith(1, { 'repo.method': 'risk.list', outcome: 'error' });
        expect(mockSpan.setStatus).toHaveBeenCalledWith({ code: SpanStatusCode.ERROR, message: 'unknown' });
        expect(mockSpan.recordException).not.toHaveBeenCalled();
        expect(mockSpan.end).toHaveBeenCalledTimes(1);
    });

    it('names the code of a thrown plain object in the span status', async () => {
        const thrown = { code: 'P2002' };
        await expect(
            traceRepository('control.create', ctx, async () => {
                throw thrown;
            }),
        ).rejects.toBe(thrown);
        expect(mockSpan.setStatus).toHaveBeenCalledWith({ code: SpanStatusCode.ERROR, message: 'P2002' });
        expect(mockSpan.recordException).not.toHaveBeenCalled();
    });
});
