/**
 * What the emailed questionnaire link shows its respondent: the questions
 * and the choices, never how the reviewing workspace scores them.
 *
 * Both public routes run for real over the real usecase; only the database
 * and the side channels are mocked.
 */
const mockPrisma = {
    vendorAssessment: { findFirst: jest.fn(), update: jest.fn() },
    vendor: { findUnique: jest.fn() },
    vendorAssessmentTemplate: { findUnique: jest.fn() },
    vendorAssessmentTemplateQuestion: { findMany: jest.fn() },
    vendorAssessmentAnswer: { findMany: jest.fn(), upsert: jest.fn() },
    evidence: { findMany: jest.fn() },
    user: { findUnique: jest.fn() },
};

jest.mock('@/lib/prisma', () => ({ prisma: mockPrisma }));
jest.mock('@/lib/db-context', () => ({
    runInTenantContext: jest.fn(async (_ctx: unknown, fn: (tx: unknown) => unknown) => fn(mockPrisma)),
}));
jest.mock('@/app-layer/context-system', () => ({
    ensureTenantSystemUser: jest.fn(async (tenantId: string) => `sys_${tenantId}`),
}));
jest.mock('@/app-layer/events/audit', () => ({ logEvent: jest.fn() }));

import { NextRequest } from 'next/server';
import { GET } from '@/app/api/vendor-assessment/[assessmentId]/route';
import { POST } from '@/app/api/vendor-assessment/[assessmentId]/submit/route';
import { hashAccessToken } from '@/lib/security/external-assessment-access';

const TOKEN = 'q'.repeat(43);
const params = { params: Promise.resolve({ assessmentId: 'assess-1' }) };

const QUESTION = {
    id: 'q1',
    sortOrder: 0,
    prompt: 'Do you encrypt backups?',
    answerType: 'SINGLE_SELECT',
    required: true,
    weight: 7,
    optionsJson: [
        { label: 'Yes', value: 'yes', points: 0 },
        { label: 'No', value: 'no', points: 41, note: 'reviewer only' },
    ],
    scaleConfigJson: null,
    riskPointsJson: { no: 41 },
};
const SCALE = {
    ...QUESTION,
    id: 'q2',
    answerType: 'SCALE',
    optionsJson: null,
    scaleConfigJson: { min: 1, max: 4, labels: ['Poor', 'Good'], pointsPerStep: 9 },
};

beforeEach(() => {
    jest.clearAllMocks();
    mockPrisma.vendorAssessment.findFirst.mockResolvedValue({
        id: 'assess-1',
        tenantId: 'tenant-1',
        vendorId: 'vendor-1',
        templateId: null,
        templateVersionId: 'tv-1',
        status: 'SENT',
        requestedByUserId: 'user-1',
        externalAccessTokenHash: hashAccessToken(TOKEN),
        externalAccessTokenExpiresAt: new Date(Date.now() + 3_600_000),
    });
    mockPrisma.vendor.findUnique.mockResolvedValue({ name: 'Acme' });
    mockPrisma.vendorAssessmentTemplate.findUnique.mockResolvedValue({
        name: 'Security questionnaire',
        description: null,
        sections: [
            { id: 's1', sortOrder: 0, title: 'Backups', description: null, questions: [QUESTION, SCALE] },
        ],
    });
    mockPrisma.vendorAssessmentAnswer.findMany.mockResolvedValue([]);
    mockPrisma.vendorAssessmentTemplateQuestion.findMany.mockResolvedValue([QUESTION]);
    mockPrisma.vendorAssessmentAnswer.upsert.mockResolvedValue({});
    mockPrisma.vendorAssessment.update.mockResolvedValue({});
    mockPrisma.evidence.findMany.mockResolvedValue([]);
    mockPrisma.user.findUnique.mockResolvedValue(null);
});

describe('the questionnaire a respondent is sent', () => {
    it('carries each question and its choices, and nothing about how they score', async () => {
        const res = await GET(
            new NextRequest(`https://app.test/api/vendor-assessment/assess-1?t=${TOKEN}`),
            params,
        );
        expect(res.status).toBe(200);
        const body = await res.json();

        expect(body.template.sections[0].questions).toEqual([
            {
                id: 'q1',
                sortOrder: 0,
                prompt: 'Do you encrypt backups?',
                answerType: 'SINGLE_SELECT',
                required: true,
                optionsJson: [
                    { label: 'Yes', value: 'yes' },
                    { label: 'No', value: 'no' },
                ],
                scaleConfigJson: null,
            },
            {
                id: 'q2',
                sortOrder: 0,
                prompt: 'Do you encrypt backups?',
                answerType: 'SCALE',
                required: true,
                optionsJson: null,
                scaleConfigJson: { min: 1, max: 4, labels: ['Poor', 'Good'] },
            },
        ]);
    });

    it('is answered without the score the answers earned', async () => {
        const res = await POST(
            new NextRequest('https://app.test/api/vendor-assessment/assess-1/submit', {
                method: 'POST',
                body: JSON.stringify({
                    token: TOKEN,
                    answers: [{ questionId: 'q1', answerJson: 'no' }],
                }),
            }),
            params,
        );
        expect(res.status).toBe(200);
        const body = await res.json();
        expect(Object.keys(body).sort()).toEqual(['status', 'submittedAt']);

        // The workspace still records it.
        expect(mockPrisma.vendorAssessment.update).toHaveBeenCalledWith(
            expect.objectContaining({ data: expect.objectContaining({ score: 41 * 7 }) }),
        );
    });
});
