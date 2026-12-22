/**
 * The external-assessment evaluation job, run against a faked database,
 * guard, embedder and evaluator: each gate's refusal reason, each way a
 * domain ends NOT_ASSESSED (retrieval, no passages, guard, model failure,
 * omission), the passage budget, and how the run's final status is chosen.
 */
const mockDb = {
    nis2ExternalEvaluationRun: { updateMany: jest.fn(), findFirstOrThrow: jest.fn() },
    tenantSecuritySettings: { findUnique: jest.fn() },
    nis2ExternalAssessmentFile: { count: jest.fn() },
    nis2ExternalAssessmentChunk: { findMany: jest.fn() },
    nis2ExternalEvaluationItem: { createMany: jest.fn() },
};
const mockGuardInput = jest.fn();
const mockGuardEgress = jest.fn();
const mockLogAiDecision = jest.fn();
const mockListDomains = jest.fn();
const mockListQuestions = jest.fn();
const mockPassageProvider = jest.fn();
const mockEmbedPassages = jest.fn();
const mockNearest = jest.fn();
const mockGetEvaluator = jest.fn();
const mockRecordMetric = jest.fn();

jest.mock('@/lib/db-context', () => ({
    runInTenantContext: (_ctx: unknown, fn: (db: unknown) => unknown) => fn(mockDb),
}));
jest.mock('@/app-layer/ai/guard', () => ({
    guardUntrustedInput: (...a: unknown[]) => mockGuardInput(...a),
    guardEgress: (...a: unknown[]) => mockGuardEgress(...a),
}));
jest.mock('@/app-layer/ai/decision-log', () => ({
    logAiDecision: (...a: unknown[]) => mockLogAiDecision(...a),
}));
jest.mock('@/app-layer/repositories/Nis2GapAssessmentRepository', () => ({
    Nis2GapAssessmentRepository: {
        listDomains: (...a: unknown[]) => mockListDomains(...a),
        listQuestions: (...a: unknown[]) => mockListQuestions(...a),
    },
}));
jest.mock('@/app-layer/services/nis2-external-passages', () => ({
    passageEmbeddingProvider: (...a: unknown[]) => mockPassageProvider(...a),
    embedAssessmentPassages: (...a: unknown[]) => mockEmbedPassages(...a),
    nearestPassages: (...a: unknown[]) => mockNearest(...a),
}));
jest.mock('@/app-layer/ai/nis2-external-evaluation', () => ({
    ...jest.requireActual('@/app-layer/ai/nis2-external-evaluation'),
    getNis2Evaluator: (...a: unknown[]) => mockGetEvaluator(...a),
}));
jest.mock('@/lib/observability/integration-metrics', () => ({
    recordNis2ExternalEvaluation: (...a: unknown[]) => mockRecordMetric(...a),
}));

import { runNis2ExternalEvaluation } from '@/app-layer/services/nis2-external-evaluate';
import type { DomainEvaluation, DomainPrompt, ModelAnswer, Nis2Evaluator } from '@/app-layer/ai/nis2-external-evaluation';
import type { EmbeddingProvider, EmbeddingResult } from '@/lib/ai/embeddings/types';

const INPUT = { tenantId: 'tenant-a', runId: 'run-1' };
const ACK = { externalAiBusinessDataAckAt: new Date('2026-12-01'), externalAiBusinessDataAckByUserId: 'user-elena' };
const PASSAGE_TEXT = 'All laptops are encrypted with full disk encryption managed centrally.';

function guard(blocked: boolean, ruleIds: string[] = []) {
    return { verdict: blocked ? 'malicious' : 'clean', ruleIds, blocked };
}

function embedderReturning(result: (texts: readonly string[]) => EmbeddingResult, model = 'emb-1'): EmbeddingProvider {
    return {
        providerId: 'inflect-stub',
        specifier: `inflect-stub/${model}`,
        model,
        dimensions: 2,
        embed: jest.fn(async (texts: readonly string[]) => result(texts)),
    };
}

const goodEmbedder = () =>
    embedderReturning((texts) => ({ ok: true, vectors: texts.map(() => [1, 0]), model: 'emb-1', dimensions: 2 }));

function evaluatorAnswering(answer: DomainEvaluation, model = 'claude-x'): Nis2Evaluator & { calls: DomainPrompt[] } {
    const calls: DomainPrompt[] = [];
    return {
        provider: 'stub',
        model,
        calls,
        evaluateDomain: async (prompt: DomainPrompt) => {
            calls.push(prompt);
            return answer;
        },
    };
}

function answer(questionId: string, over: Partial<ModelAnswer> = {}): ModelAnswer {
    return {
        questionId,
        verdict: 'MET',
        rationale: 'Encryption is enforced.',
        gap: '',
        remediation: [],
        citations: [{ passage: 'P1', quote: 'encrypted with full disk encryption' }],
        ...over,
    };
}

const DOMAIN_A = { id: 1, code: 'D1', name: { en: 'Assets' }, description: { en: 'Asset rules' } };
const DOMAIN_EMPTY = { id: 2, code: 'D2', name: { en: 'Empty' }, description: null };
const question = (id: string, domainId = 1) => ({
    id,
    domainId,
    text: { en: `Question ${id}` },
    plainText: null,
    legalBasis: 'Art. 21',
});

function setGates(over: { settings?: unknown; ready?: number; claimed?: number } = {}) {
    mockDb.nis2ExternalEvaluationRun.updateMany.mockImplementation(async (args: { data: { status?: string } }) =>
        args.data.status === 'RUNNING' ? { count: over.claimed ?? 1 } : { count: 1 },
    );
    mockDb.nis2ExternalEvaluationRun.findFirstOrThrow.mockResolvedValue({ assessmentId: 'asmt-1' });
    mockDb.tenantSecuritySettings.findUnique.mockResolvedValue(
        'settings' in over ? over.settings : { aiResidency: 'EXTERNAL', ...ACK },
    );
    mockDb.nis2ExternalAssessmentFile.count.mockResolvedValue(over.ready ?? 2);
}

function finalStatus(): { status: string; statusReason: string | null } | undefined {
    const finishing = mockDb.nis2ExternalEvaluationRun.updateMany.mock.calls
        .map((c) => c[0] as { where: { status?: string }; data: { status: string; statusReason: string | null } })
        .filter((a) => a.where.status === 'RUNNING');
    return finishing.length ? finishing[finishing.length - 1].data : undefined;
}

function writtenItems(): Array<Record<string, unknown>> {
    return mockDb.nis2ExternalEvaluationItem.createMany.mock.calls.flatMap(
        (c) => (c[0] as { data: Array<Record<string, unknown>> }).data,
    );
}

beforeEach(() => {
    jest.clearAllMocks();
    mockGuardInput.mockResolvedValue(guard(false));
    mockGuardEgress.mockResolvedValue(guard(false));
    mockListDomains.mockResolvedValue([DOMAIN_A, DOMAIN_EMPTY]);
    mockListQuestions.mockResolvedValue([question('q1'), question('q2')]);
    mockEmbedPassages.mockResolvedValue({ ok: true });
    mockNearest.mockResolvedValue([
        { queryIndex: 0, chunkId: 'c1', distance: 0.1 },
        { queryIndex: 1, chunkId: 'c1', distance: 0.1 },
    ]);
    mockDb.nis2ExternalAssessmentChunk.findMany.mockResolvedValue([
        { id: 'c1', text: PASSAGE_TEXT, page: 3, sectionPath: 'IT', fileId: 'f1', file: { originalName: 'policy.pdf' } },
    ]);
    mockPassageProvider.mockResolvedValue({ ok: true, provider: goodEmbedder() });
});

describe('the claim and the gates', () => {
    it('does nothing when the run is no longer QUEUED', async () => {
        setGates({ claimed: 0 });
        await expect(runNis2ExternalEvaluation(INPUT, { evaluator: evaluatorAnswering({ ok: true, answers: [], model: 'm', tokensIn: 0, tokensOut: 0 }) }))
            .resolves.toEqual({ outcome: 'NOT_QUEUED', domains: 0, items: 0 });
        expect(mockDb.tenantSecuritySettings.findUnique).not.toHaveBeenCalled();
        expect(mockRecordMetric).toHaveBeenCalledWith(expect.objectContaining({ outcome: 'NOT_QUEUED' }));
    });

    it('fails a LOCAL_ONLY workspace before choosing a model', async () => {
        setGates({ settings: { aiResidency: 'LOCAL_ONLY', ...ACK } });
        const result = await runNis2ExternalEvaluation(INPUT);
        expect(result).toEqual({ outcome: 'FAILED', reason: 'LOCAL_ONLY_RESIDENCY', domains: 0, items: 0 });
        expect(mockGetEvaluator).not.toHaveBeenCalled();
        expect(finalStatus()).toEqual(expect.objectContaining({ status: 'FAILED', statusReason: 'LOCAL_ONLY_RESIDENCY' }));
    });

    it('fails a workspace that has not acknowledged the business-data transfer', async () => {
        setGates({ settings: { aiResidency: 'EXTERNAL', externalAiBusinessDataAckAt: null, externalAiBusinessDataAckByUserId: null } });
        const result = await runNis2ExternalEvaluation(INPUT);
        expect(result.reason).toBe('EXTERNAL_AI_BUSINESS_DATA_UNACKNOWLEDGED');
    });

    it('fails with the factory refusal when no evaluator is injected', async () => {
        setGates({ settings: { aiResidency: null, ...ACK } });
        mockGetEvaluator.mockReturnValue({ ok: false, reason: 'MODEL_NOT_CONFIGURED' });
        const result = await runNis2ExternalEvaluation(INPUT);
        expect(mockGetEvaluator).toHaveBeenCalledWith({ residency: null });
        expect(result).toEqual({ outcome: 'FAILED', reason: 'MODEL_NOT_CONFIGURED', domains: 0, items: 0 });
    });

    it('uses the factory evaluator when it offers one', async () => {
        setGates();
        const evaluator = evaluatorAnswering({ ok: true, answers: [answer('q1'), answer('q2')], model: 'claude-x', tokensIn: 5, tokensOut: 7 });
        mockGetEvaluator.mockReturnValue({ ok: true, evaluator });
        const result = await runNis2ExternalEvaluation(INPUT);
        expect(mockGetEvaluator).toHaveBeenCalledWith({ residency: 'EXTERNAL' });
        expect(evaluator.calls).toHaveLength(1);
        expect(result).toEqual({ outcome: 'COMPLETED', domains: 1, items: 2 });
    });

    it('fails when the assessment has no READY file', async () => {
        setGates({ ready: 0 });
        const result = await runNis2ExternalEvaluation(INPUT, { evaluator: evaluatorAnswering({ ok: true, answers: [], model: 'm', tokensIn: 0, tokensOut: 0 }) });
        expect(result.reason).toBe('NO_READABLE_FILE');
    });

    it('fails when no embedding provider is available', async () => {
        setGates();
        mockPassageProvider.mockResolvedValue({ ok: false, refusal: 'LOCAL_ONLY_NO_LOCAL_MODEL' });
        const result = await runNis2ExternalEvaluation(INPUT, { evaluator: evaluatorAnswering({ ok: true, answers: [], model: 'm', tokensIn: 0, tokensOut: 0 }) });
        expect(result.reason).toBe('EMBEDDINGS_UNAVAILABLE');
        expect(mockEmbedPassages).not.toHaveBeenCalled();
    });

    it('fails when the passages cannot be embedded', async () => {
        setGates();
        mockEmbedPassages.mockResolvedValue({ ok: false, reason: 'TIMEOUT' });
        const result = await runNis2ExternalEvaluation(INPUT, { evaluator: evaluatorAnswering({ ok: true, answers: [], model: 'm', tokensIn: 0, tokensOut: 0 }) });
        expect(result.reason).toBe('EMBEDDINGS_UNAVAILABLE');
        expect(mockListDomains).not.toHaveBeenCalled();
    });

    it('marks the run FAILED UNEXPECTED and rethrows an unexpected error', async () => {
        setGates();
        mockListDomains.mockRejectedValue(new Error('db down'));
        await expect(
            runNis2ExternalEvaluation(INPUT, { evaluator: evaluatorAnswering({ ok: true, answers: [], model: 'm', tokensIn: 0, tokensOut: 0 }) }),
        ).rejects.toThrow('db down');
        expect(finalStatus()).toEqual(expect.objectContaining({ status: 'FAILED', statusReason: 'UNEXPECTED' }));
        expect(mockRecordMetric).toHaveBeenCalledWith(expect.objectContaining({ outcome: 'FAILED', reason: 'UNEXPECTED' }));
    });
});

describe('a domain that is answered', () => {
    it('keeps the first answer per question, marks a missing one MODEL_OMITTED and empty text as null', async () => {
        setGates();
        mockListQuestions.mockResolvedValue([question('q1'), question('q2'), question('q3')]);
        const evaluator = evaluatorAnswering({
            ok: true,
            answers: [
                answer('q1', { rationale: '', remediation: ['Rotate keys yearly'] }),
                answer('q1', { verdict: 'NOT_MET' }),
                answer('q2', { verdict: 'PARTIAL', citations: [{ passage: 'P9', quote: 'nothing like this anywhere' }] }),
            ],
            model: 'claude-x',
            tokensIn: 10,
            tokensOut: 20,
        });
        const result = await runNis2ExternalEvaluation(INPUT, { evaluator });

        const items = writtenItems();
        const q1 = items.find((i) => i.questionId === 'q1');
        expect(q1).toEqual(
            expect.objectContaining({ verdict: 'MET', rationale: null, gap: null, remediation: JSON.stringify(['Rotate keys yearly']) }),
        );
        expect(JSON.parse(String(q1?.citations))).toHaveLength(1);
        expect(items.find((i) => i.questionId === 'q2')).toEqual(
            expect.objectContaining({ verdict: 'NO_EVIDENCE', verdictReason: 'NO_VERIFIED_CITATION', modelVerdict: 'PARTIAL', citations: null, citationsDropped: 1 }),
        );
        expect(items.find((i) => i.questionId === 'q3')).toEqual(
            expect.objectContaining({ verdict: 'NOT_ASSESSED', verdictReason: 'MODEL_OMITTED' }),
        );
        expect(result).toEqual({ outcome: 'PARTIAL', reason: 'MODEL_OMITTED', domains: 1, items: 3 });
        expect(mockLogAiDecision).toHaveBeenCalledWith(
            mockDb,
            expect.anything(),
            expect.objectContaining({ model: 'claude-x', outputSummary: 'D1: MET 1, NO_EVIDENCE 1, NOT_ASSESSED 1' }),
        );
        expect(evaluator.calls[0].user).toContain('Question q1');
    });

    it('writes NOT_ASSESSED with the model failure reason and falls back to the asked model name', async () => {
        setGates();
        const evaluator = evaluatorAnswering({ ok: false, reason: 'MODEL_REFUSED', detail: 'REFUSAL', model: null, tokensIn: 3, tokensOut: 0 });
        const result = await runNis2ExternalEvaluation(INPUT, { evaluator });
        expect(writtenItems().map((i) => i.verdictReason)).toEqual(['MODEL_REFUSED', 'MODEL_REFUSED']);
        expect(mockLogAiDecision).toHaveBeenCalledWith(
            mockDb,
            expect.anything(),
            expect.objectContaining({ model: 'claude-x', outputSummary: 'D1: MODEL_REFUSED (REFUSAL)' }),
        );
        expect(result).toEqual({ outcome: 'PARTIAL', reason: 'MODEL_REFUSED', domains: 1, items: 2 });
    });

    it('records the model that failed when the failure names one', async () => {
        setGates();
        const evaluator = evaluatorAnswering({ ok: false, reason: 'MODEL_FAILED', detail: '500', model: 'claude-fallback', tokensIn: 0, tokensOut: 0 });
        await runNis2ExternalEvaluation(INPUT, { evaluator });
        expect(mockLogAiDecision).toHaveBeenCalledWith(mockDb, expect.anything(), expect.objectContaining({ model: 'claude-fallback' }));
    });

    it('withholds the answer when the guard blocks it', async () => {
        setGates();
        mockGuardEgress.mockImplementation(async (_ctx: unknown, _content: unknown, opts: { source: string }) =>
            guard(opts.source === 'nis2-external-evaluation:answer'),
        );
        const evaluator = evaluatorAnswering({ ok: true, answers: [answer('q1')], model: 'claude-x', tokensIn: 1, tokensOut: 1 });
        const result = await runNis2ExternalEvaluation(INPUT, { evaluator });
        expect(writtenItems().every((i) => i.verdictReason === 'GUARD_BLOCKED')).toBe(true);
        expect(mockLogAiDecision).toHaveBeenCalledWith(
            mockDb,
            expect.anything(),
            expect.objectContaining({ outputSummary: 'D1: answer withheld by the AI guard' }),
        );
        expect(result.reason).toBe('GUARD_BLOCKED');
    });

    it('never calls the model when the guard blocks the passages', async () => {
        setGates();
        mockGuardInput.mockResolvedValue(guard(true, ['inj.override']));
        const evaluator = evaluatorAnswering({ ok: true, answers: [], model: 'm', tokensIn: 0, tokensOut: 0 });
        const result = await runNis2ExternalEvaluation(INPUT, { evaluator });
        expect(evaluator.calls).toHaveLength(0);
        expect(mockLogAiDecision).not.toHaveBeenCalled();
        expect(result.reason).toBe('GUARD_BLOCKED');
    });
});

describe('retrieval', () => {
    const evaluator = () => evaluatorAnswering({ ok: true, answers: [answer('q1'), answer('q2')], model: 'claude-x', tokensIn: 0, tokensOut: 0 });

    it('is RETRIEVAL_FAILED when the question embedding fails', async () => {
        setGates();
        mockPassageProvider.mockResolvedValue({
            ok: true,
            provider: embedderReturning(() => ({ ok: false, reason: 'TIMEOUT' })),
        });
        const result = await runNis2ExternalEvaluation(INPUT, { evaluator: evaluator() });
        expect(writtenItems().map((i) => i.verdictReason)).toEqual(['RETRIEVAL_FAILED', 'RETRIEVAL_FAILED']);
        expect(mockNearest).not.toHaveBeenCalled();
        expect(result.reason).toBe('RETRIEVAL_FAILED');
    });

    it('is RETRIEVAL_FAILED when the embedding answers with another model', async () => {
        setGates();
        mockPassageProvider.mockResolvedValue({
            ok: true,
            provider: embedderReturning((texts) => ({ ok: true, vectors: texts.map(() => [1, 0]), model: 'other', dimensions: 2 })),
        });
        const result = await runNis2ExternalEvaluation(INPUT, { evaluator: evaluator() });
        expect(result.reason).toBe('RETRIEVAL_FAILED');
    });

    it('is RETRIEVAL_FAILED when fewer vectors come back than questions', async () => {
        setGates();
        mockPassageProvider.mockResolvedValue({
            ok: true,
            provider: embedderReturning(() => ({ ok: true, vectors: [[1, 0]], model: 'emb-1', dimensions: 2 })),
        });
        const result = await runNis2ExternalEvaluation(INPUT, { evaluator: evaluator() });
        expect(result.reason).toBe('RETRIEVAL_FAILED');
    });

    it('is NO_PASSAGES when no hit maps to a question', async () => {
        setGates();
        mockNearest.mockResolvedValue([{ queryIndex: 7, chunkId: 'c9', distance: 0.2 }]);
        const result = await runNis2ExternalEvaluation(INPUT, { evaluator: evaluator() });
        expect(mockDb.nis2ExternalAssessmentChunk.findMany).not.toHaveBeenCalled();
        expect(result.reason).toBe('NO_PASSAGES');
    });

    it('is NO_PASSAGES when none of the picked passages can be read', async () => {
        setGates();
        mockDb.nis2ExternalAssessmentChunk.findMany.mockResolvedValue([]);
        const result = await runNis2ExternalEvaluation(INPUT, { evaluator: evaluator() });
        expect(result.reason).toBe('NO_PASSAGES');
    });

    it('stops adding passages at the character budget, keeping at least one', async () => {
        setGates();
        mockNearest.mockResolvedValue([
            { queryIndex: 0, chunkId: 'big', distance: 0.1 },
            { queryIndex: 1, chunkId: 'next', distance: 0.1 },
        ]);
        const big = `${PASSAGE_TEXT} ${'x'.repeat(100_000)}`;
        mockDb.nis2ExternalAssessmentChunk.findMany.mockResolvedValue([
            { id: 'big', text: big, page: null, sectionPath: null, fileId: 'f1', file: { originalName: 'a.pdf' } },
            { id: 'next', text: 'y'.repeat(30_000), page: null, sectionPath: null, fileId: 'f1', file: { originalName: 'a.pdf' } },
        ]);
        await runNis2ExternalEvaluation(INPUT, { evaluator: evaluator() });
        expect(mockLogAiDecision).toHaveBeenCalledWith(
            mockDb,
            expect.anything(),
            expect.objectContaining({ sanitizedInput: expect.objectContaining({ chunkIds: ['big'] }) }),
        );
    });
});

describe('the run status', () => {
    it('names the commonest NOT_ASSESSED reason, alphabetically on a tie', async () => {
        setGates();
        mockListDomains.mockResolvedValue([DOMAIN_A, { id: 3, code: 'D3', name: { en: 'People' }, description: { en: 'x' } }]);
        mockListQuestions.mockResolvedValue([question('q1', 1), question('q2', 3)]);
        // Domain 1: one omitted (q1 has no answer). Domain 3: guard-blocked input.
        mockGuardInput
            .mockResolvedValueOnce(guard(false))
            .mockResolvedValueOnce(guard(true));
        const evaluator = evaluatorAnswering({ ok: true, answers: [], model: 'claude-x', tokensIn: 0, tokensOut: 0 });
        const result = await runNis2ExternalEvaluation(INPUT, { evaluator });
        expect(result).toEqual({ outcome: 'PARTIAL', reason: 'GUARD_BLOCKED', domains: 2, items: 2 });
        expect(finalStatus()).toEqual(expect.objectContaining({ status: 'PARTIAL', statusReason: 'GUARD_BLOCKED' }));
    });
});
