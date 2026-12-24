/**
 * The embedding seam's outcome metric: one counter and one histogram,
 * created on the first record and reused after, labelled with provider,
 * operation and outcome, with a negative duration recorded as zero.
 */
const mockCounterAdd = jest.fn();
const mockHistogramRecord = jest.fn();
const mockCreateCounter = jest.fn(() => ({ add: mockCounterAdd }));
const mockCreateHistogram = jest.fn(() => ({ record: mockHistogramRecord }));

jest.mock('@opentelemetry/api', () => ({
    metrics: {
        getMeter: () => ({ createCounter: mockCreateCounter, createHistogram: mockCreateHistogram }),
    },
}));

import { outcomeOf, recordEmbeddingRequest } from '@/lib/ai/embeddings/metrics';

it('words a failure as its lower-cased reason and a success as ok', () => {
    expect(outcomeOf(null)).toBe('ok');
    expect(outcomeOf('EMPTY_INPUT')).toBe('empty_input');
});

it('creates its instruments once and records every call against them', () => {
    recordEmbeddingRequest({ provider: 'inflect-local', operation: 'embed', outcome: 'ok', durationMs: 42 });
    recordEmbeddingRequest({ provider: 'inflect-stub', operation: 'rerank', outcome: 'batch_too_large', durationMs: -5 });

    expect(mockCreateCounter).toHaveBeenCalledTimes(1);
    expect(mockCreateCounter).toHaveBeenCalledWith('embeddings.requests', expect.objectContaining({ unit: '1' }));
    expect(mockCreateHistogram).toHaveBeenCalledTimes(1);
    expect(mockCreateHistogram).toHaveBeenCalledWith('embeddings.request.duration', expect.objectContaining({ unit: 'ms' }));

    expect(mockCounterAdd.mock.calls).toEqual([
        [1, { provider: 'inflect-local', operation: 'embed', outcome: 'ok' }],
        [1, { provider: 'inflect-stub', operation: 'rerank', outcome: 'batch_too_large' }],
    ]);
    expect(mockHistogramRecord.mock.calls).toEqual([
        [42, { provider: 'inflect-local', operation: 'embed', outcome: 'ok' }],
        [0, { provider: 'inflect-stub', operation: 'rerank', outcome: 'batch_too_large' }],
    ]);
});
