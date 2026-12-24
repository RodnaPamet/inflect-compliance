/**
 * NIS2 self-assessment usecases: the get-or-create of the active run, the
 * standalone re-run, answers saved against a run that cannot be read, how
 * notes and missing users are stored, and the two best-effort steps after
 * completion (onboarding advance, readiness snapshot) failing without
 * failing the completion.
 */
const mockDb = {};
jest.mock('@/lib/db-context', () => ({
    runInTenantContext: jest.fn(async (_ctx: unknown, fn: (tx: unknown) => unknown) => fn(mockDb)),
}));

const mockRepo = {
    listAssessments: jest.fn(),
    createAssessment: jest.fn(),
    lockAssessmentStatusForShare: jest.fn(),
    getQuestionById: jest.fn(),
    upsertAnswer: jest.fn(),
    markAssessmentCompleted: jest.fn(),
    listDomains: jest.fn(),
    listQuestions: jest.fn(),
    listAnswers: jest.fn(),
};
jest.mock('@/app-layer/repositories/Nis2GapAssessmentRepository', () => ({
    Nis2GapAssessmentRepository: mockRepo,
}));
const mockLogEvent = jest.fn();
jest.mock('@/app-layer/events/audit', () => ({ logEvent: (...a: unknown[]) => mockLogEvent(...a) }));
const mockOnboarding = { getOnboardingState: jest.fn(), completeOnboardingStep: jest.fn() };
jest.mock('@/app-layer/usecases/onboarding', () => mockOnboarding);
const mockSnapshot = jest.fn();
jest.mock('@/app-layer/usecases/nis2-readiness', () => ({ snapshotNis2Readiness: (...a: unknown[]) => mockSnapshot(...a) }));
const mockWarn = jest.fn();
jest.mock('@/lib/observability/logger', () => ({ logger: { warn: (...a: unknown[]) => mockWarn(...a) } }));

import {
    startStandaloneNis2Assessment,
    getNis2AssessmentState,
    saveNis2Answer,
    completeNis2Assessment,
} from '@/app-layer/usecases/onboarding-nis2';
import { ConflictError } from '@/lib/errors/types';
import { makeRequestContext } from '../helpers/make-context';

const ctx = makeRequestContext('ADMIN');
const noUser = makeRequestContext('ADMIN', { userId: undefined as unknown as string });

beforeEach(() => {
    for (const fn of Object.values(mockRepo)) fn.mockReset();
    mockLogEvent.mockReset();
    mockOnboarding.getOnboardingState.mockReset();
    mockOnboarding.completeOnboardingStep.mockReset();
    mockSnapshot.mockReset();
    mockWarn.mockReset();
});

describe('startStandaloneNis2Assessment', () => {
    it('creates an in-progress standalone run and audits it', async () => {
        mockRepo.createAssessment.mockResolvedValue({ id: 'run-2' });
        const out = await startStandaloneNis2Assessment(ctx);
        expect(out).toEqual({ id: 'run-2' });
        expect(mockRepo.createAssessment).toHaveBeenCalledWith(mockDb, ctx, {
            createdById: 'user-1',
            source: 'STANDALONE',
            status: 'IN_PROGRESS',
        });
        expect(mockLogEvent.mock.calls[0][2]).toMatchObject({ action: 'NIS2_ASSESSMENT_STARTED', entityId: 'run-2' });
    });

    it('records no creator when the context names no user', async () => {
        mockRepo.createAssessment.mockResolvedValue({ id: 'run-3' });
        await startStandaloneNis2Assessment(noUser);
        expect(mockRepo.createAssessment.mock.calls[0][2].createdById).toBeNull();
    });

    it('refuses a reader', async () => {
        await expect(startStandaloneNis2Assessment(makeRequestContext('READER'))).rejects.toThrow();
        expect(mockRepo.createAssessment).not.toHaveBeenCalled();
    });
});

describe('getNis2AssessmentState', () => {
    it('creates the wizard baseline on first touch and reports progress', async () => {
        mockRepo.listDomains.mockResolvedValue([{ id: 'd1' }]);
        mockRepo.listQuestions.mockResolvedValue([{ id: 'q1' }, { id: 'q2' }]);
        mockRepo.listAssessments.mockResolvedValue([]);
        mockRepo.createAssessment.mockResolvedValue({ id: 'run-1', status: 'NOT_STARTED' });
        mockRepo.listAnswers.mockResolvedValue([
            { questionId: 'q1', answer: 'YES', note: 'Documented' },
            { questionId: 'q2', answer: 'NO' },
        ]);
        const state = await getNis2AssessmentState(noUser);
        expect(mockRepo.createAssessment).toHaveBeenCalledWith(mockDb, noUser, {
            createdById: null,
            source: 'WIZARD_BASELINE',
        });
        expect(state.assessmentId).toBe('run-1');
        expect(state.answers).toEqual([
            { questionId: 'q1', answer: 'YES', note: 'Documented' },
            { questionId: 'q2', answer: 'NO', note: null },
        ]);
        expect(state.progress).toEqual({ answered: 2, total: 2 });
    });

    it('creates the baseline under the caller when one is named', async () => {
        mockRepo.listDomains.mockResolvedValue([]);
        mockRepo.listQuestions.mockResolvedValue([]);
        mockRepo.listAssessments.mockResolvedValue([]);
        mockRepo.createAssessment.mockResolvedValue({ id: 'run-1', status: 'NOT_STARTED' });
        mockRepo.listAnswers.mockResolvedValue([]);
        await getNis2AssessmentState(ctx);
        expect(mockRepo.createAssessment.mock.calls[0][2].createdById).toBe('user-1');
    });
});

describe('saveNis2Answer', () => {
    beforeEach(() => {
        mockRepo.getQuestionById.mockResolvedValue({ id: 'q1' });
        mockRepo.listAssessments.mockResolvedValue([{ id: 'run-1', status: 'IN_PROGRESS' }]);
        mockRepo.upsertAnswer.mockResolvedValue({ id: 'ans-1' });
    });

    it('refuses an unknown question', async () => {
        mockRepo.getQuestionById.mockResolvedValue(null);
        await expect(saveNis2Answer(ctx, { questionId: 'nope', answer: 'YES' })).rejects.toThrow('Unknown NIS2 question "nope".');
        expect(mockRepo.upsertAnswer).not.toHaveBeenCalled();
    });

    it('refuses as finalised when the run cannot be read under the lock', async () => {
        mockRepo.lockAssessmentStatusForShare.mockResolvedValue(null);
        const err = await saveNis2Answer(ctx, { questionId: 'q1', answer: 'YES' }).catch((e: unknown) => e);
        expect(err).toBeInstanceOf(ConflictError);
        expect((err as ConflictError).details).toEqual({ reason: 'NIS2_RUN_FINALISED' });
        expect(mockRepo.upsertAnswer).not.toHaveBeenCalled();
    });

    it('stores a blank note as null and records no answerer without a user', async () => {
        mockRepo.lockAssessmentStatusForShare.mockResolvedValue({ status: 'IN_PROGRESS' });
        await saveNis2Answer(noUser, { questionId: 'q1', answer: 'PARTIALLY', note: '   ' });
        expect(mockRepo.upsertAnswer.mock.calls[0][2]).toEqual({
            assessmentId: 'run-1',
            questionId: 'q1',
            answer: 'PARTIALLY',
            note: null,
            answeredById: null,
        });
        expect(mockLogEvent.mock.calls[0][2]).toMatchObject({ action: 'NIS2_ASSESSMENT_ANSWERED', entityId: 'ans-1' });
    });

    it('sanitises a note before storing it', async () => {
        mockRepo.lockAssessmentStatusForShare.mockResolvedValue({ status: 'IN_PROGRESS' });
        await saveNis2Answer(ctx, { questionId: 'q1', answer: 'YES', note: 'ok <script>x</script>' });
        const stored = mockRepo.upsertAnswer.mock.calls[0][2];
        expect(stored.note).not.toContain('<script>');
        expect(stored.note).toContain('ok');
        expect(stored.answeredById).toBe('user-1');
    });
});

describe('completeNis2Assessment', () => {
    beforeEach(() => {
        mockRepo.listAssessments.mockResolvedValue([{ id: 'run-1', status: 'IN_PROGRESS' }]);
        mockRepo.markAssessmentCompleted.mockResolvedValue({ id: 'run-1', status: 'COMPLETED' });
    });

    it('advances the onboarding step while onboarding is in progress', async () => {
        mockOnboarding.getOnboardingState.mockResolvedValue({ status: 'IN_PROGRESS', completedSteps: ['FRAMEWORKS'] });
        const out = await completeNis2Assessment(ctx);
        expect(out?.status).toBe('COMPLETED');
        expect(mockOnboarding.completeOnboardingStep).toHaveBeenCalledWith(ctx, 'NIS2_SELF_ASSESSMENT');
        expect(mockSnapshot).toHaveBeenCalledWith(ctx);
        expect(mockWarn).not.toHaveBeenCalled();
    });

    it('does not advance a step already completed', async () => {
        mockOnboarding.getOnboardingState.mockResolvedValue({ status: 'IN_PROGRESS', completedSteps: ['NIS2_SELF_ASSESSMENT'] });
        await completeNis2Assessment(ctx);
        expect(mockOnboarding.completeOnboardingStep).not.toHaveBeenCalled();
    });

    it('completes even when both follow-up steps throw Errors, logging each by name', async () => {
        mockOnboarding.getOnboardingState.mockRejectedValue(new TypeError('state gone'));
        mockSnapshot.mockRejectedValue(new RangeError('snapshot gone'));
        const out = await completeNis2Assessment(ctx);
        expect(out?.status).toBe('COMPLETED');
        expect(mockWarn).toHaveBeenCalledTimes(2);
        expect(mockWarn.mock.calls[0]).toEqual([
            'nis2 assessment: onboarding step advance skipped',
            { component: 'onboarding', error: { name: 'TypeError', message: 'state gone' } },
        ]);
        expect(mockWarn.mock.calls[1]).toEqual([
            'nis2 assessment: readiness snapshot skipped',
            { component: 'onboarding', error: { name: 'RangeError', message: 'snapshot gone' } },
        ]);
    });

    it('logs a thrown non-Error as an UnknownError', async () => {
        mockOnboarding.getOnboardingState.mockRejectedValue('plain string');
        mockSnapshot.mockRejectedValue(42);
        await completeNis2Assessment(ctx);
        expect(mockWarn.mock.calls[0][1].error).toEqual({ name: 'UnknownError', message: 'plain string' });
        expect(mockWarn.mock.calls[1][1].error).toEqual({ name: 'UnknownError', message: '42' });
    });
});
