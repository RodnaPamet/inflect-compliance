/**
 * NIS2 readiness — the reads and the trend snapshot, and the corners of the
 * gap materialiser the stateful test in `nis2-materialize.test.ts` does not
 * walk: which run is scored, when a snapshot is written, which domains are
 * suggested, and how a gap with sparse metadata is named and scheduled.
 */
const mockRepo = {
    listDomains: jest.fn(),
    listQuestions: jest.fn(),
    listAssessments: jest.fn(),
    listAnswers: jest.fn(),
};
const mockDb = {
    readinessSnapshot: { findFirst: jest.fn(), create: jest.fn(), findMany: jest.fn() },
};
const mockFindings = { listBySource: jest.fn() };
const mockCreateFinding = jest.fn();
const mockUpdateFinding = jest.fn();
const mockCreateTask = jest.fn();

jest.mock('@/lib/db-context', () => ({
    runInTenantContext: (_ctx: unknown, fn: (db: unknown) => unknown) => fn(mockDb),
}));
jest.mock('@/app-layer/repositories/Nis2GapAssessmentRepository', () => ({
    Nis2GapAssessmentRepository: mockRepo,
}));
jest.mock('@/app-layer/repositories/FindingRepository', () => ({ FindingRepository: mockFindings }));
jest.mock('@/app-layer/usecases/finding', () => ({
    createFinding: (...a: unknown[]) => mockCreateFinding(...a),
    updateFinding: (...a: unknown[]) => mockUpdateFinding(...a),
}));
jest.mock('@/app-layer/usecases/task', () => ({ createSourceRemediationTask: (...a: unknown[]) => mockCreateTask(...a) }));

import {
    NIS2_SNAPSHOT_FRAMEWORK_KEY,
    NIS2_SOURCE_KIND,
    computeNis2Readiness,
    listNis2ReadinessSnapshots,
    materializeNis2Gaps,
    scoreNis2Assessment,
    snapshotNis2Readiness,
    suggestNis2FocusAreas,
} from '@/app-layer/usecases/nis2-readiness';
import { makeRequestContext } from '../helpers/make-context';

const domains = [
    { id: 1, code: 'GOV', name: { en: 'Governance', de: 'Governance' } },
    { id: 2, code: 'OPS', name: { en: 'Operations', de: 'Betrieb' } },
    { id: 3, code: 'SUP', name: { en: 'Supply chain', de: 'Lieferkette' } },
    { id: 4, code: 'INC', name: { en: 'Incidents', de: 'Vorfälle' } },
];
const question = (id: string, domainId: number, over: Record<string, unknown> = {}) => ({
    id,
    domainId,
    criticality: 'HIGH',
    consequence: 'FINE',
    fineExposure: false,
    timeToFix: 'WEEKS',
    legalBasis: `§${id}`,
    plainText: { en: `Question ${id}`, de: `Frage ${id}` },
    ...over,
});

const admin = makeRequestContext('ADMIN');

beforeEach(() => {
    jest.clearAllMocks();
    mockRepo.listDomains.mockResolvedValue(domains);
    mockRepo.listQuestions.mockResolvedValue([question('q1', 1), question('q2', 2), question('q3', 3)]);
    mockRepo.listAssessments.mockResolvedValue([{ id: 'run-latest' }]);
    mockRepo.listAnswers.mockResolvedValue([]);
    mockFindings.listBySource.mockResolvedValue([]);
    mockCreateFinding.mockImplementation(async (_ctx: unknown, data: { sourceRef: string }) => ({ id: `f-${data.sourceRef}` }));
});

describe('scoreNis2Assessment with metadata outside the scoring tables', () => {
    it('weighs an unknown criticality, consequence and time-to-fix as 1', () => {
        const out = scoreNis2Assessment(
            [question('q1', 1, { criticality: 'UNRATED', consequence: 'UNKNOWN', timeToFix: 'SOMEDAY' })],
            domains.slice(0, 1),
            { q1: 'NO' },
        );
        // 1×10 + 1×3 + 0 + 1 + 2 (a NO)
        expect(out.gaps).toEqual([expect.objectContaining({ questionId: 'q1', priority: 16, priorityTier: 'LOW' })]);
        expect(out.score.overall).toBe(0);
    });

    it('counts a question whose domain is not listed in the totals but in no domain row', () => {
        const out = scoreNis2Assessment([question('q9', 99)], domains.slice(0, 1), { q9: 'YES' });
        expect(out.score.overall).toBe(100);
        expect(out.answeredTotal).toBe(1);
        expect(out.score.byDomain).toEqual([
            { domainId: 1, code: 'GOV', name: domains[0].name, score: 0, answered: 0, total: 0 },
        ]);
    });
});

describe('computeNis2Readiness', () => {
    it('scores the latest run when no run is named', async () => {
        mockRepo.listAnswers.mockResolvedValue([{ questionId: 'q1', answer: 'YES' }, { questionId: 'q2', answer: 'NO' }]);

        const out = await computeNis2Readiness(admin);

        expect(mockRepo.listAssessments).toHaveBeenCalledWith(mockDb, admin, { take: 1 });
        expect(mockRepo.listAnswers).toHaveBeenCalledWith(mockDb, admin, 'run-latest');
        expect(out.answeredTotal).toBe(2);
        expect(out.score.overall).toBe(50);
        expect(out.gaps.map((g) => g.questionId)).toEqual(['q2']);
    });

    it('scores the named run without looking up the latest', async () => {
        await computeNis2Readiness(admin, 'run-history');

        expect(mockRepo.listAssessments).not.toHaveBeenCalled();
        expect(mockRepo.listAnswers).toHaveBeenCalledWith(mockDb, admin, 'run-history');
    });

    it('scores nothing answered when the tenant has never run the assessment', async () => {
        mockRepo.listAssessments.mockResolvedValue([]);

        const out = await computeNis2Readiness(admin);

        expect(mockRepo.listAnswers).not.toHaveBeenCalled();
        expect(out).toEqual(expect.objectContaining({ answeredTotal: 0, questionTotal: 3, gaps: [] }));
        expect(out.score.overall).toBe(0);
    });

    it('is refused to a role that cannot view audit packs', async () => {
        await expect(computeNis2Readiness(makeRequestContext('CLIENT'))).rejects.toMatchObject({ status: 403 });
        expect(mockRepo.listDomains).not.toHaveBeenCalled();
    });
});

describe('snapshotNis2Readiness', () => {
    beforeEach(() => {
        mockRepo.listAnswers.mockResolvedValue([{ questionId: 'q1', answer: 'YES' }, { questionId: 'q2', answer: 'NO' }]);
    });

    it('records a point when the score changed since the last one', async () => {
        mockDb.readinessSnapshot.findFirst.mockResolvedValue({ score: 20 });

        await snapshotNis2Readiness(admin);

        expect(mockDb.readinessSnapshot.findFirst).toHaveBeenCalledWith({
            where: { tenantId: 'tenant-1', frameworkKey: NIS2_SNAPSHOT_FRAMEWORK_KEY },
            orderBy: { computedAt: 'desc' },
            select: { score: true },
        });
        expect(mockDb.readinessSnapshot.create).toHaveBeenCalledWith({
            data: {
                tenantId: 'tenant-1',
                frameworkKey: NIS2_SNAPSHOT_FRAMEWORK_KEY,
                score: 50,
                gapCount: 1,
                computedByUserId: 'user-1',
            },
        });
    });

    it('records the first point, naming nobody when no person ran it', async () => {
        mockDb.readinessSnapshot.findFirst.mockResolvedValue(null);

        await snapshotNis2Readiness({ ...admin, userId: undefined as unknown as string });

        expect(mockDb.readinessSnapshot.create).toHaveBeenCalledWith({
            data: expect.objectContaining({ score: 50, computedByUserId: null }),
        });
    });

    it('records nothing when the score has not moved', async () => {
        mockDb.readinessSnapshot.findFirst.mockResolvedValue({ score: 50 });

        await snapshotNis2Readiness(admin);

        expect(mockDb.readinessSnapshot.create).not.toHaveBeenCalled();
    });

    it('is refused to a member who cannot manage onboarding, before anything is read', async () => {
        await expect(snapshotNis2Readiness(makeRequestContext('EDITOR'))).rejects.toMatchObject({ status: 403 });
        expect(mockRepo.listDomains).not.toHaveBeenCalled();
        expect(mockDb.readinessSnapshot.create).not.toHaveBeenCalled();
    });
});

describe('listNis2ReadinessSnapshots', () => {
    it('reads the trend oldest first, bounded', async () => {
        mockDb.readinessSnapshot.findMany.mockResolvedValue([{ score: 40 }]);

        await expect(listNis2ReadinessSnapshots(admin)).resolves.toEqual([{ score: 40 }]);
        expect(mockDb.readinessSnapshot.findMany).toHaveBeenCalledWith({
            where: { tenantId: 'tenant-1', frameworkKey: NIS2_SNAPSHOT_FRAMEWORK_KEY },
            orderBy: { computedAt: 'asc' },
            select: { score: true, gapCount: true, computedAt: true },
            take: 200,
        });
    });

    it('is refused to a role that cannot view audit packs', async () => {
        await expect(listNis2ReadinessSnapshots(makeRequestContext('CLIENT'))).rejects.toMatchObject({ status: 403 });
    });
});

describe('suggestNis2FocusAreas', () => {
    it('suggests the three lowest-scoring answered domains, lowest first', async () => {
        mockRepo.listQuestions.mockResolvedValue([
            question('g1', 1), question('g2', 1),
            question('o1', 2),
            question('s1', 3),
            question('i1', 4), question('i2', 4),
            question('x1', 5),
        ]);
        mockRepo.listDomains.mockResolvedValue([...domains, { id: 5, code: 'UNANSWERED', name: { en: 'U', de: 'U' } }]);
        mockRepo.listAnswers.mockResolvedValue([
            { questionId: 'g1', answer: 'YES' }, { questionId: 'g2', answer: 'YES' },
            { questionId: 'o1', answer: 'NO' },
            { questionId: 's1', answer: 'PARTIALLY' },
            { questionId: 'i1', answer: 'YES' }, { questionId: 'i2', answer: 'NO' },
        ]);

        const out = await suggestNis2FocusAreas(admin);

        expect(out).toEqual([
            { domainId: 2, code: 'OPS', name: domains[1].name, score: 0 },
            { domainId: 3, code: 'SUP', name: domains[2].name, score: 50 },
            { domainId: 4, code: 'INC', name: domains[3].name, score: 50 },
        ]);
    });
});

describe('materializeNis2Gaps corners', () => {
    it('defaults to HIGH and above, with a task per finding', async () => {
        mockRepo.listQuestions.mockResolvedValue([
            question('crit', 1, { criticality: 'CRITICAL', fineExposure: true, timeToFix: 'QUICK_WIN' }),
            question('med', 1, { criticality: 'MEDIUM' }),
        ]);
        mockRepo.listAnswers.mockResolvedValue([{ questionId: 'crit', answer: 'NO' }, { questionId: 'med', answer: 'NO' }]);

        const before = Date.now();
        const r = await materializeNis2Gaps(admin);

        expect(r).toEqual({ created: 1, reopened: 0, closed: 0, tasksCreated: 1, eligibleGaps: 1 });
        expect(mockCreateFinding).toHaveBeenCalledWith(admin, expect.objectContaining({
            severity: 'CRITICAL',
            title: 'Question crit',
            description: 'NIS2 self-assessment gap (answered NO). Legal basis: §crit. Consequence if unaddressed: FINE (regulatory fine exposure).',
            sourceKind: NIS2_SOURCE_KIND,
            sourceRef: 'crit',
        }));
        const task = mockCreateTask.mock.calls[0][1];
        const dueInDays = (Date.parse(task.dueAt) - before) / 86_400_000;
        expect(dueInDays).toBeGreaterThan(6.99);
        expect(dueInDays).toBeLessThan(7.01);
    });

    it('names a gap by its German text, then by its id, and schedules an unknown time-to-fix at 30 days', async () => {
        mockRepo.listQuestions.mockResolvedValue([
            question('de-only', 1, { plainText: { de: 'Nur Deutsch' }, timeToFix: 'UNSURE' }),
            question('no-text', 1, { plainText: null }),
        ]);
        mockRepo.listAnswers.mockResolvedValue([{ questionId: 'de-only', answer: 'NO' }, { questionId: 'no-text', answer: 'PARTIALLY' }]);

        const before = Date.now();
        await materializeNis2Gaps(admin, {});

        const titles = mockCreateFinding.mock.calls.map((c) => c[1].title).sort();
        expect(titles).toEqual(['Nur Deutsch', 'no-text']);
        const deTask = mockCreateTask.mock.calls.find((c) => c[1].title === 'Remediate: Nur Deutsch')![1];
        const dueInDays = (Date.parse(deTask.dueAt) - before) / 86_400_000;
        expect(dueInDays).toBeGreaterThan(29.99);
        expect(dueInDays).toBeLessThan(30.01);
        const description = mockCreateFinding.mock.calls.find((c) => c[1].sourceRef === 'no-text')![1].description;
        expect(description).toBe('NIS2 self-assessment gap (answered PARTIALLY). Legal basis: §no-text. Consequence if unaddressed: FINE.');
    });

    it('ranks an unknown criticality at LOW, so only a LOW threshold takes it', async () => {
        mockRepo.listQuestions.mockResolvedValue([question('odd', 1, { criticality: 'UNRATED' })]);
        mockRepo.listAnswers.mockResolvedValue([{ questionId: 'odd', answer: 'NO' }]);

        await expect(materializeNis2Gaps(admin, { minCriticality: 'MEDIUM', dryRun: true }))
            .resolves.toMatchObject({ eligibleGaps: 0 });
        await expect(materializeNis2Gaps(admin, { minCriticality: 'LOW', dryRun: true }))
            .resolves.toMatchObject({ eligibleGaps: 1, created: 1 });
    });

    it('previews a reopen for a closed finding and a close for a remediated one, writing nothing', async () => {
        mockRepo.listQuestions.mockResolvedValue([question('q1', 1), question('q2', 1), question('q3', 1)]);
        mockRepo.listAnswers.mockResolvedValue([
            { questionId: 'q1', answer: 'NO' },
            { questionId: 'q2', answer: 'NO' },
            { questionId: 'q3', answer: 'NA' },
        ]);
        mockFindings.listBySource.mockResolvedValue([
            { id: 'f1', sourceRef: 'q1', status: 'CLOSED' },
            { id: 'f2', sourceRef: 'q2', status: 'OPEN' },
            { id: 'f3', sourceRef: 'q3', status: 'OPEN' },
            { id: 'f4', sourceRef: null, status: 'OPEN' },
        ]);

        const r = await materializeNis2Gaps(admin, { dryRun: true });

        expect(r).toEqual({ created: 0, reopened: 1, closed: 1, tasksCreated: 0, eligibleGaps: 2 });
        expect(mockFindings.listBySource).toHaveBeenCalledWith(mockDb, admin, NIS2_SOURCE_KIND);
        expect(mockUpdateFinding).not.toHaveBeenCalled();
        expect(mockCreateFinding).not.toHaveBeenCalled();
    });

    it('is refused to a reader before anything is scored', async () => {
        await expect(materializeNis2Gaps(makeRequestContext('READER'))).rejects.toMatchObject({ status: 403 });
        expect(mockRepo.listDomains).not.toHaveBeenCalled();
    });
});
