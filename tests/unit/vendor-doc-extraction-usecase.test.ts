/**
 * Unit tests — vendor-document pre-fill (propose-not-commit).
 *
 * The integration suite (tests/integration/vendor-doc-extraction.test.ts)
 * drives the happy paths against a real database. These cover what it does
 * not reach: where the text comes from, a failed extraction, the citation a
 * proposal carries, an assessment that is gone by the time proposals are
 * written, every refusal of an approval, and the answer folded into the
 * question's own vocabulary.
 */
import { makeRequestContext } from '../helpers/make-context';

const db = {
    vendorDocument: { findFirst: jest.fn() },
    vendorAssessment: { findFirst: jest.fn() },
    tenantSecuritySettings: { findUnique: jest.fn() },
    vendorDocExtraction: { create: jest.fn(), findMany: jest.fn(), findFirst: jest.fn() },
    vendorAssessmentTemplateQuestion: { findMany: jest.fn(), findFirst: jest.fn() },
    vendorAnswerProposal: {
        create: jest.fn(),
        findFirst: jest.fn(),
        findMany: jest.fn(),
        updateMany: jest.fn(),
        update: jest.fn(),
    },
    vendorAssessmentAnswer: { upsert: jest.fn() },
    finding: { findMany: jest.fn() },
};

jest.mock('@/lib/db-context', () => ({
    runInTenantContext: jest.fn(async (_ctx: unknown, fn: (d: typeof db) => unknown) => fn(db)),
}));
const mockLogEvent = jest.fn();
jest.mock('@/app-layer/events/audit', () => ({
    logEvent: (...a: unknown[]) => mockLogEvent(...a),
}));
const mockCreateFinding = jest.fn();
jest.mock('@/app-layer/usecases/finding', () => ({
    createFinding: (...a: unknown[]) => mockCreateFinding(...a),
}));
const mockExtractDocument = jest.fn();
jest.mock('@/app-layer/ai/vendor-doc', () => ({
    ...jest.requireActual('@/app-layer/ai/vendor-doc'),
    extractDocument: (...a: unknown[]) => mockExtractDocument(...a),
}));
jest.mock('@/app-layer/ai/risk-assessment/feature-gate', () => ({
    enforceFeatureGate: jest.fn(async () => undefined),
}));
jest.mock('@/app-layer/ai/risk-assessment/rate-limiter', () => ({
    checkRateLimit: jest.fn(async () => undefined),
}));
jest.mock('@/lib/agentic/flue/model-selection', () => ({
    RESIDENCY_SELECT: { aiResidency: true },
    residencyTermsFrom: jest.fn(() => ({ residency: 'EXTERNAL' })),
}));
jest.mock('@/app-layer/ai/guard', () => ({
    guardUntrustedInput: jest.fn(async () => ({ allowed: true })),
    guardEgress: jest.fn(async () => ({ allowed: true })),
    assertGuardAllowed: jest.fn(),
}));
const mockGetFileRecordText = jest.fn();
jest.mock('@/app-layer/services/vendor-doc-text', () => ({
    getFileRecordText: (...a: unknown[]) => mockGetFileRecordText(...a),
}));
const mockAnswerPointsFor = jest.fn((..._a: unknown[]) => 7);
jest.mock('@/app-layer/usecases/vendor-assessment-response', () => ({
    answerPointsFor: (...a: unknown[]) => mockAnswerPointsFor(...a),
}));

import {
    extractVendorDocument,
    approveProposal,
    rejectProposal,
    listVendorDocExtractions,
    getVendorDocExtraction,
} from '@/app-layer/usecases/vendor-doc-extraction';

const ctx = makeRequestContext('ADMIN');

type Control = { ref: string; description: string; result: 'IN_PLACE' | 'EXCEPTION' | 'NOT_TESTED' };

function extraction(over: Partial<{
    ok: boolean;
    error: string;
    auditPeriodStart: string | null;
    auditPeriodEnd: string | null;
    scope: string | null;
    auditor: string | null;
    controls: Control[];
    exceptions: Array<{ control: string; description: string }>;
}> = {}) {
    return {
        ok: over.ok ?? true,
        provider: 'stub',
        model: 'claude-test',
        ...(over.error ? { error: over.error } : {}),
        data: {
            reportType: 'SOC2_TYPE2',
            auditPeriodStart: over.auditPeriodStart === undefined ? '2025-01-01' : over.auditPeriodStart,
            auditPeriodEnd: over.auditPeriodEnd === undefined ? '2025-12-31' : over.auditPeriodEnd,
            scope: over.scope ?? null,
            auditor: over.auditor ?? null,
            trustServiceCriteria: [],
            controls: over.controls ?? [],
            exceptions: over.exceptions ?? [],
        },
    };
}

beforeEach(() => {
    jest.clearAllMocks();
    db.vendorDocument.findFirst.mockResolvedValue({ id: 'doc-1', vendorId: 'vendor-1', fileId: null });
    db.vendorAssessment.findFirst.mockResolvedValue({ vendorId: 'vendor-1' });
    db.tenantSecuritySettings.findUnique.mockResolvedValue(null);
    db.vendorDocExtraction.create.mockImplementation(async ({ data }: { data: unknown }) => ({ id: 'ext-1', ...(data as object) }));
    db.vendorDocExtraction.findMany.mockResolvedValue([]);
    db.vendorAnswerProposal.create.mockResolvedValue({});
    db.finding.findMany.mockResolvedValue([]);
    mockExtractDocument.mockResolvedValue(extraction());
});

describe('extractVendorDocument — the text it reads', () => {
    it('reads the stored file when no text is passed', async () => {
        db.vendorDocument.findFirst.mockResolvedValue({ id: 'doc-1', vendorId: 'vendor-1', fileId: 'file-9' });
        mockGetFileRecordText.mockResolvedValue('SOC 2 report body');

        await extractVendorDocument(ctx, { documentId: 'doc-1' });

        expect(mockGetFileRecordText).toHaveBeenCalledWith(db, 'tenant-1', 'file-9');
        expect(mockExtractDocument).toHaveBeenCalledWith('SOC 2 report body', { residency: 'EXTERNAL' });
    });

    it('passes empty text when the document has no file and no text is given', async () => {
        await extractVendorDocument(ctx, { documentId: 'doc-1' });

        expect(mockGetFileRecordText).not.toHaveBeenCalled();
        expect(mockExtractDocument).toHaveBeenCalledWith('', expect.anything());
    });

    it('passes empty text when the stored file has no readable text', async () => {
        db.vendorDocument.findFirst.mockResolvedValue({ id: 'doc-1', vendorId: 'vendor-1', fileId: 'file-9' });
        mockGetFileRecordText.mockResolvedValue(null);

        await extractVendorDocument(ctx, { documentId: 'doc-1' });

        expect(mockExtractDocument).toHaveBeenCalledWith('', expect.anything());
    });

    it('does not read the file when the caller passes text', async () => {
        db.vendorDocument.findFirst.mockResolvedValue({ id: 'doc-1', vendorId: 'vendor-1', fileId: 'file-9' });

        await extractVendorDocument(ctx, { documentId: 'doc-1', text: 'given text' });

        expect(mockGetFileRecordText).not.toHaveBeenCalled();
        expect(mockExtractDocument).toHaveBeenCalledWith('given text', expect.anything());
    });

    it('refuses an assessment that does not exist before any model call', async () => {
        db.vendorAssessment.findFirst.mockResolvedValue(null);

        await expect(
            extractVendorDocument(ctx, { documentId: 'doc-1', assessmentId: 'gone' }),
        ).rejects.toMatchObject({ status: 404, message: 'Assessment not found' });
        expect(mockExtractDocument).not.toHaveBeenCalled();
    });
});

describe('extractVendorDocument — the extraction it records', () => {
    it('records a failed extraction with its error and no period', async () => {
        mockExtractDocument.mockResolvedValue(
            extraction({ ok: false, error: 'model timed out', auditPeriodStart: null, auditPeriodEnd: null }),
        );

        const result = await extractVendorDocument(ctx, { documentId: 'doc-1', text: 'x' });

        expect(result).toEqual({
            extractionId: 'ext-1',
            status: 'FAILED',
            reportType: 'SOC2_TYPE2',
            proposalsCreated: 0,
            findingsProposed: 0,
        });
        const data = db.vendorDocExtraction.create.mock.calls[0][0].data;
        expect(data).toMatchObject({
            status: 'FAILED',
            errorMessage: 'model timed out',
            auditPeriodStart: null,
            auditPeriodEnd: null,
            assessmentId: null,
        });
    });

    it('keeps the scope and the auditor, cleaned of markup', async () => {
        mockExtractDocument.mockResolvedValue(
            extraction({ scope: 'Payments <b>platform</b>', auditor: '<i>Audit LLP</i>' }),
        );

        await extractVendorDocument(ctx, { documentId: 'doc-1', text: 'x' });

        const data = db.vendorDocExtraction.create.mock.calls[0][0].data;
        expect(data.scope).toBe('Payments platform');
        expect(data.auditor).toBe('Audit LLP');
        expect(data.auditPeriodStart).toEqual(new Date('2025-01-01'));
        expect(data.errorMessage).toBeNull();
    });
});

describe('extractVendorDocument — the proposals it writes', () => {
    const accessControl: Control = { ref: 'CC6.1', description: 'Logical access', result: 'IN_PLACE' };
    const encryptionException: Control = { ref: 'CC6.7', description: 'Encryption', result: 'EXCEPTION' };

    function withQuestions() {
        db.vendorAssessment.findFirst
            .mockResolvedValueOnce({ vendorId: 'vendor-1' })
            .mockResolvedValueOnce({ id: 'assess-1', templateId: null, templateVersionId: 'tv-1' });
        db.vendorAssessmentTemplateQuestion.findMany.mockResolvedValue([
            { id: 'q-access', prompt: 'Do you enforce MFA for all staff?' },
            { id: 'q-crypto', prompt: 'Is customer data encrypted at rest?' },
            { id: 'q-other', prompt: 'Do you have a canteen?' },
        ]);
    }

    it('proposes YES for a control in place and PARTIAL for one with an exception', async () => {
        withQuestions();
        mockExtractDocument.mockResolvedValue(extraction({ controls: [accessControl, encryptionException] }));

        const result = await extractVendorDocument(ctx, { documentId: 'doc-1', assessmentId: 'assess-1', text: 'x' });

        expect(result.proposalsCreated).toBe(2);
        const created = db.vendorAnswerProposal.create.mock.calls.map((c) => c[0].data);
        expect(created).toEqual([
            expect.objectContaining({
                questionId: 'q-access',
                templateQuestionId: 'q-access',
                confidence: 'high',
                proposedAnswerJson: expect.objectContaining({ value: 'YES', controls: ['CC6.1'] }),
                sourceCitation: 'SOC 2 CC6.1 — no exceptions, period 2025-01-01..2025-12-31',
            }),
            expect.objectContaining({
                questionId: 'q-crypto',
                confidence: 'medium',
                proposedAnswerJson: expect.objectContaining({ value: 'PARTIAL', controls: ['CC6.7'] }),
                sourceCitation: 'SOC 2 CC6.7 — exception noted, period 2025-01-01..2025-12-31',
            }),
        ]);
    });

    it('says the period is not stated when the report gives neither end', async () => {
        withQuestions();
        mockExtractDocument.mockResolvedValue(
            extraction({ controls: [accessControl], auditPeriodStart: null, auditPeriodEnd: null }),
        );

        await extractVendorDocument(ctx, { documentId: 'doc-1', assessmentId: 'assess-1', text: 'x' });

        expect(db.vendorAnswerProposal.create.mock.calls[0][0].data.sourceCitation).toBe(
            'SOC 2 CC6.1 — no exceptions, period n/a',
        );
    });

    it('marks the missing end of a half-stated period', async () => {
        withQuestions();
        mockExtractDocument.mockResolvedValue(
            extraction({ controls: [accessControl], auditPeriodStart: null, auditPeriodEnd: '2025-12-31' }),
        );

        await extractVendorDocument(ctx, { documentId: 'doc-1', assessmentId: 'assess-1', text: 'x' });
        expect(db.vendorAnswerProposal.create.mock.calls[0][0].data.sourceCitation).toBe(
            'SOC 2 CC6.1 — no exceptions, period ?..2025-12-31',
        );

        jest.clearAllMocks();
        db.vendorDocExtraction.create.mockResolvedValue({ id: 'ext-2' });
        withQuestions();
        mockExtractDocument.mockResolvedValue(
            extraction({ controls: [accessControl], auditPeriodStart: '2025-01-01', auditPeriodEnd: null }),
        );
        await extractVendorDocument(ctx, { documentId: 'doc-1', assessmentId: 'assess-1', text: 'x' });
        expect(db.vendorAnswerProposal.create.mock.calls[0][0].data.sourceCitation).toBe(
            'SOC 2 CC6.1 — no exceptions, period 2025-01-01..?',
        );
    });

    it('proposes nothing when the assessment is gone by the time proposals are written', async () => {
        db.vendorAssessment.findFirst
            .mockResolvedValueOnce({ vendorId: 'vendor-1' })
            .mockResolvedValueOnce(null);
        mockExtractDocument.mockResolvedValue(extraction({ controls: [accessControl] }));

        const result = await extractVendorDocument(ctx, { documentId: 'doc-1', assessmentId: 'assess-1', text: 'x' });

        expect(result.proposalsCreated).toBe(0);
        expect(db.vendorAssessmentTemplateQuestion.findMany).not.toHaveBeenCalled();
        expect(db.vendorAnswerProposal.create).not.toHaveBeenCalled();
    });

    it('ignores a recorded finding with no source reference when deciding what was raised', async () => {
        db.finding.findMany.mockResolvedValue([{ sourceRef: null }, { sourceRef: 'doc-1:CC7.2' }]);
        mockCreateFinding.mockResolvedValue({ id: 'f-1' });
        mockExtractDocument.mockResolvedValue(
            extraction({
                exceptions: [
                    { control: 'CC7.2', description: 'Alerts not reviewed' },
                    { control: 'CC8.1', description: 'Changes not approved' },
                ],
            }),
        );

        const result = await extractVendorDocument(ctx, {
            documentId: 'doc-1',
            text: 'x',
            materializeExceptions: true,
        });

        expect(result.findingsProposed).toBe(1);
        expect(mockCreateFinding).toHaveBeenCalledTimes(1);
        expect(mockCreateFinding).toHaveBeenCalledWith(ctx, expect.objectContaining({ sourceRef: 'doc-1:CC8.1' }));
    });
});

describe('approveProposal — refusals', () => {
    const pending = {
        id: 'p-1',
        assessmentId: 'assess-1',
        questionId: 'q-1',
        templateQuestionId: 'q-1',
        proposedAnswerJson: { value: 'YES' },
        sourceCitation: 'SOC 2 CC6.1 — no exceptions, period n/a',
    };

    beforeEach(() => {
        db.vendorAnswerProposal.findFirst.mockResolvedValue(pending);
        db.vendorAssessment.findFirst.mockResolvedValue({ status: 'IN_PROGRESS' });
        db.vendorAnswerProposal.updateMany.mockResolvedValue({ count: 1 });
        db.vendorAssessmentTemplateQuestion.findFirst.mockResolvedValue({
            answerType: 'YES_NO',
            weight: 1,
            optionsJson: null,
            riskPointsJson: null,
        });
        db.vendorAssessmentAnswer.upsert.mockResolvedValue({ id: 'ans-1' });
        db.vendorAnswerProposal.update.mockResolvedValue({});
    });

    it('refuses a proposal that does not exist', async () => {
        db.vendorAnswerProposal.findFirst.mockResolvedValue(null);
        await expect(approveProposal(ctx, 'p-1')).rejects.toMatchObject({ status: 404 });
    });

    it('refuses when the assessment is gone', async () => {
        db.vendorAssessment.findFirst.mockResolvedValue(null);
        await expect(approveProposal(ctx, 'p-1')).rejects.toMatchObject({
            status: 404,
            message: 'Assessment not found',
        });
        expect(db.vendorAnswerProposal.updateMany).not.toHaveBeenCalled();
    });

    it('refuses when the question the proposal answers was deleted', async () => {
        db.vendorAssessmentTemplateQuestion.findFirst.mockResolvedValue(null);
        await expect(approveProposal(ctx, 'p-1')).rejects.toMatchObject({ status: 404 });
        expect(db.vendorAssessmentAnswer.upsert).not.toHaveBeenCalled();
    });

    it('refuses a reader', async () => {
        await expect(approveProposal(makeRequestContext('READER'), 'p-1')).rejects.toMatchObject({ status: 403 });
        expect(db.vendorAnswerProposal.findFirst).not.toHaveBeenCalled();
    });
});

describe('approveProposal — the answer in the question\'s vocabulary', () => {
    function proposalWith(proposedAnswerJson: unknown) {
        db.vendorAnswerProposal.findFirst.mockResolvedValue({
            id: 'p-1',
            assessmentId: 'assess-1',
            questionId: 'q-1',
            templateQuestionId: 'q-1',
            proposedAnswerJson,
            sourceCitation: 'SOC 2 CC6.1 — no exceptions, period n/a',
        });
    }
    function question(answerType: string, optionsJson: unknown = null) {
        db.vendorAssessmentTemplateQuestion.findFirst.mockResolvedValue({
            answerType,
            weight: 1,
            optionsJson,
            riskPointsJson: null,
        });
    }
    const written = () => db.vendorAssessmentAnswer.upsert.mock.calls[0][0].create.answerJson;

    beforeEach(() => {
        db.vendorAssessment.findFirst.mockResolvedValue({ status: 'SUBMITTED' });
        db.vendorAnswerProposal.updateMany.mockResolvedValue({ count: 1 });
        db.vendorAssessmentAnswer.upsert.mockResolvedValue({ id: 'ans-1' });
        db.vendorAnswerProposal.update.mockResolvedValue({});
    });

    it('takes a bare value edited by the reviewer as the answer value', async () => {
        proposalWith({ value: 'PARTIAL' });
        question('YES_NO');

        await approveProposal(ctx, 'p-1', ' Yes ');

        expect(written()).toEqual({ value: 'yes' });
        expect(mockAnswerPointsFor).toHaveBeenCalledWith(expect.objectContaining({ answerType: 'YES_NO' }), { value: 'yes' });
    });

    it.each([
        [true, 'yes'],
        [false, 'no'],
    ])('folds a yes/no boolean %s to %s', async (value, folded) => {
        proposalWith({ value });
        question('YES_NO');

        const result = await approveProposal(ctx, 'p-1');

        expect(result).toEqual({ answerId: 'ans-1' });
        expect(written()).toEqual({ value: folded });
    });

    it('refuses a yes/no answer that is neither', async () => {
        proposalWith({ value: 3 });
        question('YES_NO');

        await expect(approveProposal(ctx, 'p-1')).rejects.toMatchObject({ status: 400 });
        expect(db.vendorAssessmentAnswer.upsert).not.toHaveBeenCalled();
    });

    it('takes a listed option of a single-select question', async () => {
        proposalWith({ value: 'quarterly' });
        question('SINGLE_SELECT', [null, 'loose string', { label: 'no value' }, { value: 'quarterly' }, { value: 'yearly' }]);

        await approveProposal(ctx, 'p-1');

        expect(written()).toEqual({ value: 'quarterly' });
    });

    it.each([
        ['an option the question does not list', { value: 'monthly' }, [{ value: 'quarterly' }]],
        ['a value that is not text', { value: 4 }, [{ value: 'quarterly' }]],
        ['any value when the question lists no options', { value: 'quarterly' }, null],
    ])('refuses %s for a single-select question', async (_label, answer, options) => {
        proposalWith(answer);
        question('SINGLE_SELECT', options);

        await expect(approveProposal(ctx, 'p-1')).rejects.toMatchObject({ status: 400 });
        expect(db.vendorAssessmentAnswer.upsert).not.toHaveBeenCalled();
    });

    it('writes a free-text answer as proposed', async () => {
        proposalWith({ value: 'PARTIAL', controls: ['CC6.7'] });
        question('TEXT');

        await approveProposal(ctx, 'p-1');

        expect(written()).toEqual({ value: 'PARTIAL', controls: ['CC6.7'] });
        expect(db.vendorAssessmentAnswer.upsert.mock.calls[0][0].create).toMatchObject({
            templateQuestionId: 'q-1',
            computedPoints: 7,
            reviewerNotes: 'Pre-filled from SOC 2 CC6.1 — no exceptions, period n/a',
        });
        expect(db.vendorAnswerProposal.update).toHaveBeenCalledWith({
            where: { id: 'p-1' },
            data: { createdAnswerId: 'ans-1' },
        });
    });
});

describe('rejectProposal, listVendorDocExtractions, getVendorDocExtraction', () => {
    it('refuses to reject a proposal that does not exist', async () => {
        db.vendorAnswerProposal.findFirst.mockResolvedValue(null);
        await expect(rejectProposal(ctx, 'p-x')).rejects.toMatchObject({ status: 404 });
        expect(db.vendorAnswerProposal.update).not.toHaveBeenCalled();
    });

    it('lists a vendor\'s recent extractions, newest first', async () => {
        db.vendorDocExtraction.findMany.mockResolvedValue([{ id: 'ext-2' }, { id: 'ext-1' }]);

        const rows = await listVendorDocExtractions(makeRequestContext('READER'), 'vendor-1');

        expect(rows).toEqual([{ id: 'ext-2' }, { id: 'ext-1' }]);
        expect(db.vendorDocExtraction.findMany).toHaveBeenCalledWith({
            where: { tenantId: 'tenant-1', vendorId: 'vendor-1' },
            orderBy: { createdAt: 'desc' },
            take: 50,
        });
    });

    it('returns an extraction with its proposals in the order they were written', async () => {
        db.vendorDocExtraction.findFirst.mockResolvedValue({ id: 'ext-1', status: 'EXTRACTED' });
        db.vendorAnswerProposal.findMany.mockResolvedValue([{ id: 'p-1' }, { id: 'p-2' }]);

        const result = await getVendorDocExtraction(makeRequestContext('READER'), 'ext-1');

        expect(result).toEqual({ id: 'ext-1', status: 'EXTRACTED', proposals: [{ id: 'p-1' }, { id: 'p-2' }] });
        expect(db.vendorAnswerProposal.findMany).toHaveBeenCalledWith({
            where: { tenantId: 'tenant-1', extractionId: 'ext-1' },
            orderBy: { createdAt: 'asc' },
            take: 500,
        });
    });

    it('refuses an extraction that does not exist', async () => {
        db.vendorDocExtraction.findFirst.mockResolvedValue(null);
        await expect(getVendorDocExtraction(ctx, 'ext-x')).rejects.toMatchObject({ status: 404 });
        expect(db.vendorAnswerProposal.findMany).not.toHaveBeenCalled();
    });
});
