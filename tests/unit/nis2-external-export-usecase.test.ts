/**
 * The external NIS2 assessment's spreadsheet and opt-in gap tasks
 * (`usecases/nis2-external-export.ts`), with the database, the evaluation
 * read, the workbook writer and the task writer faked.
 *
 * The integration suite (`tests/integration/nis2-external-export.test.ts`)
 * proves the workbook against a real assessment. This one holds the rows
 * the spreadsheet carries for the shapes a real question bank rarely gives:
 * a question the bank no longer lists, a domain with no name in the
 * exporter's language, a met question that still carries gap text, a file
 * nobody cited, and every refusal of the task writer.
 */

const mockDb = {
    nis2ExternalAssessment: { findFirst: jest.fn() },
    nis2ExternalAssessmentFile: { findMany: jest.fn() },
};

jest.mock('@/lib/db-context', () => ({
    runInTenantContext: jest.fn((_ctx: unknown, fn: (db: unknown) => unknown) => fn(mockDb)),
}));

const mockGetEvaluation = jest.fn();
jest.mock('@/app-layer/usecases/nis2-external-evaluation', () => ({
    NIS2_EXTERNAL_GAP_TASK_SOURCE: 'NIS2_EXTERNAL_GAP',
    getNis2ExternalEvaluation: (...args: unknown[]) => mockGetEvaluation(...args),
}));

const mockListQuestions = jest.fn();
const mockListDomains = jest.fn();
jest.mock('@/app-layer/repositories/Nis2GapAssessmentRepository', () => ({
    Nis2GapAssessmentRepository: {
        listQuestions: (...args: unknown[]) => mockListQuestions(...args),
        listDomains: (...args: unknown[]) => mockListDomains(...args),
    },
}));

const mockWriteXlsx = jest.fn();
jest.mock('@/lib/xlsx/write-xlsx', () => ({
    writeXlsx: (...args: unknown[]) => mockWriteXlsx(...args),
}));

const mockCreateTask = jest.fn();
jest.mock('@/app-layer/usecases/task', () => ({
    createTask: (...args: unknown[]) => mockCreateTask(...args),
}));

const mockLogEvent = jest.fn();
jest.mock('@/app-layer/events/audit', () => ({
    logEvent: (...args: unknown[]) => mockLogEvent(...args),
}));

import {
    createNis2ExternalGapTask,
    exportNis2ExternalAssessment,
} from '@/app-layer/usecases/nis2-external-export';
import type { ReportWording } from '@/lib/pdf/wording';
import type { XlsxSheet } from '@/lib/xlsx/write-xlsx';
import { makeRequestContext } from '../helpers/make-context';

const DAY_MS = 24 * 60 * 60 * 1000;

/** A translator that names its key, so a row says which wording it chose. */
const wording = {
    t: (key: string, vars?: Record<string, unknown>) => (vars ? `${key}${JSON.stringify(vars)}` : key),
    locale: 'en',
} as unknown as ReportWording;

const DOMAINS = [
    { id: 1, code: 'GOV', name: { en: 'Governance', de: 'Steuerung' } },
    // No English name: the exporter reads the first language there is.
    { id: 2, code: 'OPS', name: { de: 'Betrieb' } },
];

const QUESTIONS = [
    // 30 + 9 + 8 + 2 + 2 = 51 for a NOT_MET: URGENT.
    {
        id: 'Q1', domainId: 1, criticality: 'HIGH', consequence: 'FINE', fineExposure: true,
        timeToFix: 'WEEKS', legalBasis: '§Q1', plainText: { en: 'Is there a policy?', de: 'Gibt es eine Richtlinie?' },
    },
    // 20 + 3 + 0 + 1 + 1 = 25 for a PARTIAL: LOW.
    {
        id: 'Q2', domainId: 2, criticality: 'MEDIUM', consequence: 'AUDIT_FINDING', fineExposure: false,
        timeToFix: 'MONTHS', legalBasis: '§Q2', plainText: { en: 'Question two', de: 'Frage zwei' },
    },
    {
        id: 'Q4', domainId: 1, criticality: 'LOW', consequence: 'AUDIT_FINDING', fineExposure: false,
        timeToFix: 'DAYS', legalBasis: '§Q4', plainText: { en: 'Question four', de: 'Frage vier' },
    },
];

type Item = Record<string, unknown> & { questionId: string };

function item(questionId: string, over: Record<string, unknown> = {}): Item {
    return {
        questionId,
        domainId: 1,
        domainCode: 'GOV',
        domainName: { en: 'Governance' },
        question: { en: `Question ${questionId}` },
        legalBasis: `§${questionId}`,
        verdict: 'MET',
        verdictReason: null,
        modelVerdict: null,
        rationale: null,
        gap: null,
        remediation: [],
        citations: [],
        citationsDropped: 0,
        review: null,
        gapTask: null,
        ...over,
    };
}

function review(finalVerdict: string, over: Record<string, unknown> = {}) {
    return {
        decision: 'ACCEPTED',
        finalVerdict,
        note: null,
        reviewedAt: new Date('2026-12-01T00:00:00Z'),
        reviewerName: 'Assessor',
        ...over,
    };
}

const ITEMS: Item[] = [
    item('Q1', {
        verdict: 'NOT_MET',
        question: { en: 'Is there a policy?', de: 'Gibt es eine Richtlinie?' },
        rationale: 'No approved policy was found.',
        gap: 'No policy',
        remediation: ['Write it', 'Approve it'],
        citations: [{ fileId: 'f1', fileName: 'policy.pdf', page: 3, sectionPath: 'Policy > Access' }],
        review: review('NOT_MET', { note: 'checked' }),
    }),
    item('Q2', {
        domainId: 2,
        domainCode: 'OPS',
        domainName: {},
        question: { de: 'Frage zwei' },
        verdict: 'MET',
        citations: [{ fileId: 'f1', fileName: 'policy.pdf', page: null, sectionPath: null }],
        review: review('PARTIAL', { decision: 'OVERRIDDEN' }),
    }),
    // A question the bank no longer lists: still reported, never ranked.
    item('Q3', { question: {}, verdict: 'NO_EVIDENCE' }),
    // A met question whose draft carried gap text: the text is not exported.
    item('Q4', { verdict: 'MET', gap: 'stale gap text' }),
];

const READINESS = {
    overall: 50,
    byDomain: [
        { domainId: 1, code: 'GOV', score: 60, answered: 3, total: 3 },
        { domainId: 2, code: 'OPS', score: 50, answered: 1, total: 1 },
        // A domain the bank no longer lists: its code alone.
        { domainId: 9, code: 'X', score: 0, answered: 0, total: 0 },
    ],
    gapCount: 2,
    fineExposureGaps: 1,
    answered: 4,
    total: 4,
    confirmed: 2,
    provisional: true,
};

const FILES = [
    { id: 'f1', originalName: 'policy.pdf', status: 'READY', statusReason: null, chunkCount: 4 },
    { id: 'f2', originalName: 'scan.png', status: 'FAILED', statusReason: 'UNREADABLE', chunkCount: 0 },
];

function evaluation(over: Record<string, unknown> = {}) {
    return { run: null, reviewedRunId: 'run-1', items: ITEMS, readiness: READINESS, ...over };
}

function sheetsWritten(): XlsxSheet[] {
    expect(mockWriteXlsx).toHaveBeenCalledTimes(1);
    return mockWriteXlsx.mock.calls[0][0] as XlsxSheet[];
}

function rowsOf(name: string) {
    const sheet = sheetsWritten().find((s) => s.name === name);
    if (!sheet) throw new Error(`no sheet ${name}`);
    return sheet.rows as Array<Array<string | number>>;
}

const admin = () => makeRequestContext('ADMIN');

beforeEach(() => {
    jest.clearAllMocks();
    mockGetEvaluation.mockResolvedValue(evaluation());
    mockDb.nis2ExternalAssessment.findFirst.mockResolvedValue({ id: 'asm-1', title: 'Supplier Ltd — Q3 review' });
    mockDb.nis2ExternalAssessmentFile.findMany.mockResolvedValue(FILES);
    mockListQuestions.mockResolvedValue(QUESTIONS);
    mockListDomains.mockResolvedValue(DOMAINS);
    mockWriteXlsx.mockResolvedValue(new Uint8Array([1, 2, 3]));
    mockCreateTask.mockImplementation(async (_ctx: unknown, input: { title: string }) => ({
        id: 'task-1',
        key: 'TSK-1',
        title: input.title,
    }));
});

describe('exportNis2ExternalAssessment', () => {
    it('names the file from the assessment title and audits the export', async () => {
        const out = await exportNis2ExternalAssessment(admin(), 'asm-1', wording);

        expect(out.filename).toBe('nis2-external-supplier-ltd-q3-review.xlsx');
        expect(out.bytes).toEqual(new Uint8Array([1, 2, 3]));
        expect(mockDb.nis2ExternalAssessmentFile.findMany).toHaveBeenCalledWith(
            expect.objectContaining({ where: { tenantId: 'tenant-1', assessmentId: 'asm-1' }, take: 500 }),
        );
        expect(mockLogEvent).toHaveBeenCalledWith(
            mockDb,
            expect.anything(),
            expect.objectContaining({
                action: 'NIS2_EXTERNAL_ASSESSMENT_EXPORTED',
                entityId: 'asm-1',
                detailsJson: expect.objectContaining({ recordCount: 4 }),
                metadata: { runId: 'run-1', gaps: 2, provisional: true },
            }),
        );
    });

    it('names a title with nothing to slug "assessment"', async () => {
        mockDb.nis2ExternalAssessment.findFirst.mockResolvedValue({ id: 'asm-1', title: '!!! ???' });
        const out = await exportNis2ExternalAssessment(admin(), 'asm-1', wording);
        expect(out.filename).toBe('nis2-external-assessment.xlsx');
    });

    it('summarises the score, the files read and every domain, a domain the bank lost by its code', async () => {
        await exportNis2ExternalAssessment(admin(), 'asm-1', wording);
        const rows = rowsOf('nis2External.sheetSummary');

        expect(rows).toContainEqual(['nis2External.assessment', 'Supplier Ltd — Q3 review']);
        expect(rows).toContainEqual(['nis2External.scoreStatus', 'nis2External.provisional']);
        expect(rows).toContainEqual(['nis2External.filesRead', 1]);
        expect(rows).toContainEqual(['nis2External.questionsConfirmed', 'nis2External.ofTotal{"count":2,"total":4}']);
        expect(rows.slice(-3)).toEqual([
            ['GOV Governance', 60],
            ['OPS Betrieb', 50],
            ['X', 0],
        ]);
    });

    it('calls a score final once every scored question is confirmed', async () => {
        mockGetEvaluation.mockResolvedValue(evaluation({ readiness: { ...READINESS, provisional: false } }));
        await exportNis2ExternalAssessment(admin(), 'asm-1', wording);
        expect(rowsOf('nis2External.sheetSummary')).toContainEqual(['nis2External.scoreStatus', 'nis2External.final']);
    });

    it('writes one assessment row per question, with the final verdict and where its sources are', async () => {
        await exportNis2ExternalAssessment(admin(), 'asm-1', wording);
        const rows = rowsOf('nis2External.sheetAssessment');
        const byId = new Map(rows.map((r) => [r[1], r]));

        expect(byId.get('Q1')).toEqual([
            'GOV Governance',
            'Q1',
            'Is there a policy?',
            '§Q1',
            'nis2External.criticality.HIGH',
            'nis2External.verdict.NOT_MET',
            'nis2External.reviewConfirmed',
            '',
            'No approved policy was found.',
            'No policy',
            'checked',
            'policy.pdf, nis2External.page{"page":3}, Policy > Access',
        ]);
        // An override shows the draft it replaced; a gap without text is blank.
        expect(byId.get('Q2')).toEqual([
            'OPS',
            'Q2',
            'Frage zwei',
            '§Q2',
            'nis2External.criticality.MEDIUM',
            'nis2External.verdict.PARTIAL',
            'nis2External.reviewOverridden',
            'nis2External.verdict.MET',
            '',
            '',
            '',
            'policy.pdf',
        ]);
        // A question the bank no longer lists has no criticality, and a draft
        // is labelled as one.
        expect(byId.get('Q3')).toEqual([
            'GOV Governance',
            'Q3',
            '',
            '§Q3',
            '',
            'nis2External.verdict.NO_EVIDENCE',
            'nis2External.reviewDraft',
            '',
            '',
            '',
            '',
            '',
        ]);
        // A met question's gap text is not a gap.
        expect(byId.get('Q4')?.[9]).toBe('');
    });

    it('ranks the scored gaps and numbers their remediation, leaving out a question the bank no longer lists', async () => {
        await exportNis2ExternalAssessment(admin(), 'asm-1', wording);
        const rows = rowsOf('nis2External.sheetGaps');

        expect(rows.map((r) => [r[0], r[1], r[3]])).toEqual([
            [1, 'nis2External.tier.URGENT', 'Q1'],
            [2, 'nis2External.tier.LOW', 'Q2'],
        ]);
        expect(rows[0].slice(8)).toEqual(['nis2External.yes', 'No policy', '1. Write it\n2. Approve it']);
        expect(rows[1].slice(8)).toEqual(['nis2External.no', '', '']);
    });

    it('indexes every file with the questions citing it, and a file nobody cited with none', async () => {
        await exportNis2ExternalAssessment(admin(), 'asm-1', wording);
        expect(rowsOf('nis2External.sheetEvidence')).toEqual([
            ['policy.pdf', 'nis2External.fileStatus.READY', '', 4, 'Q1, Q2', 2],
            ['scan.png', 'nis2External.fileStatus.FAILED', 'UNREADABLE', 0, '', 0],
        ]);
    });

    it.each([
        ['no finished run', { reviewedRunId: null }],
        ['no verdicts', { items: [] }],
        ['no score', { readiness: null }],
    ])('refuses an assessment with %s, before reading anything else', async (_label, over) => {
        mockGetEvaluation.mockResolvedValue(evaluation(over));
        await expect(exportNis2ExternalAssessment(admin(), 'asm-1', wording)).rejects.toMatchObject({ status: 409 });
        expect(mockDb.nis2ExternalAssessment.findFirst).not.toHaveBeenCalled();
        expect(mockWriteXlsx).not.toHaveBeenCalled();
    });

    it('answers 404 for an assessment it cannot read, and writes nothing', async () => {
        mockDb.nis2ExternalAssessment.findFirst.mockResolvedValue(null);
        await expect(exportNis2ExternalAssessment(admin(), 'asm-1', wording)).rejects.toMatchObject({ status: 404 });
        expect(mockWriteXlsx).not.toHaveBeenCalled();
        expect(mockLogEvent).not.toHaveBeenCalled();
    });

    it('refuses a role that reads nothing before the evaluation is read', async () => {
        await expect(
            exportNis2ExternalAssessment(makeRequestContext('CLIENT'), 'asm-1', wording),
        ).rejects.toMatchObject({ status: 403 });
        expect(mockGetEvaluation).not.toHaveBeenCalled();
    });
});

describe('createNis2ExternalGapTask', () => {
    it('makes one task for a confirmed gap, prioritised and due by its tier', async () => {
        const before = Date.now();
        const out = await createNis2ExternalGapTask(admin(), 'asm-1', 'Q1');

        expect(out).toEqual({ taskId: 'task-1', key: 'TSK-1', created: true });
        const input = mockCreateTask.mock.calls[0][1];
        expect(input).toMatchObject({
            title: 'Remediate (Supplier Ltd — Q3 review): Is there a policy?',
            description:
                'External NIS2 assessment "Supplier Ltd — Q3 review", question Q1 (§Q1).\n\n' +
                'Gap: No policy\n\n' +
                'Remediation:\n1. Write it\n2. Approve it',
            type: 'CONTROL_GAP',
            severity: 'HIGH',
            priority: 'P0',
            source: 'AUDIT',
            metadataJson: { source: 'NIS2_EXTERNAL_GAP', assessmentId: 'asm-1', questionId: 'Q1', legalBasis: '§Q1' },
        });
        const due = new Date(input.dueAt).getTime();
        expect(due).toBeGreaterThanOrEqual(before + 7 * DAY_MS);
        expect(due).toBeLessThanOrEqual(Date.now() + 7 * DAY_MS);
        expect(mockLogEvent).toHaveBeenCalledWith(
            mockDb,
            expect.anything(),
            expect.objectContaining({
                action: 'NIS2_EXTERNAL_GAP_TASK_CREATED',
                detailsJson: { category: 'custom', questionId: 'Q1', taskId: 'task-1', priorityTier: 'URGENT' },
            }),
        );
    });

    it('makes a task for a gap the bank no longer ranks as a medium one, with only what it knows', async () => {
        const longQuestion = 'x'.repeat(300);
        mockGetEvaluation.mockResolvedValue(
            evaluation({
                items: [item('Q3', { question: { en: longQuestion }, verdict: 'NO_EVIDENCE', review: review('NO_EVIDENCE') })],
            }),
        );
        const before = Date.now();
        await createNis2ExternalGapTask(admin(), 'asm-1', 'Q3');

        const input = mockCreateTask.mock.calls[0][1];
        expect(input.title).toHaveLength(200);
        expect(input.title.startsWith('Remediate (Supplier Ltd — Q3 review): xxx')).toBe(true);
        expect(input.description).toBe('External NIS2 assessment "Supplier Ltd — Q3 review", question Q3 (§Q3).');
        expect(input).toMatchObject({ severity: 'MEDIUM', priority: 'P2' });
        const due = new Date(input.dueAt).getTime();
        expect(due).toBeGreaterThanOrEqual(before + 60 * DAY_MS);
        expect(due).toBeLessThanOrEqual(Date.now() + 60 * DAY_MS);
    });

    it('returns the task an earlier request made, and makes nothing', async () => {
        mockGetEvaluation.mockResolvedValue(
            evaluation({
                items: [item('Q1', { verdict: 'NOT_MET', review: review('NOT_MET'), gapTask: { id: 'task-0', key: 'TSK-0' } })],
            }),
        );
        await expect(createNis2ExternalGapTask(admin(), 'asm-1', 'Q1')).resolves.toEqual({
            taskId: 'task-0',
            key: 'TSK-0',
            created: false,
        });
        expect(mockCreateTask).not.toHaveBeenCalled();
        expect(mockLogEvent).not.toHaveBeenCalled();
    });

    it.each([
        ['a question with no verdict', 'Q9', evaluation()],
        ['an assessment with no finished run', 'Q1', evaluation({ reviewedRunId: null })],
    ])('answers 404 for %s', async (_label, questionId, view) => {
        mockGetEvaluation.mockResolvedValue(view);
        await expect(createNis2ExternalGapTask(admin(), 'asm-1', questionId)).rejects.toMatchObject({ status: 404 });
        expect(mockCreateTask).not.toHaveBeenCalled();
    });

    it('refuses a gap an assessor has not confirmed', async () => {
        mockGetEvaluation.mockResolvedValue(evaluation({ items: [item('Q1', { verdict: 'NOT_MET' })] }));
        await expect(createNis2ExternalGapTask(admin(), 'asm-1', 'Q1')).rejects.toMatchObject({
            status: 409,
            details: { reason: 'VERDICT_NOT_CONFIRMED' },
        });
        expect(mockCreateTask).not.toHaveBeenCalled();
    });

    it('refuses a question the assessor confirmed as met', async () => {
        mockGetEvaluation.mockResolvedValue(
            evaluation({ items: [item('Q1', { verdict: 'NOT_MET', review: review('MET', { decision: 'OVERRIDDEN' }) })] }),
        );
        await expect(createNis2ExternalGapTask(admin(), 'asm-1', 'Q1')).rejects.toMatchObject({
            status: 409,
            details: { reason: 'NOT_A_GAP' },
        });
        expect(mockCreateTask).not.toHaveBeenCalled();
    });

    it('answers 404 when the assessment cannot be read, and makes nothing', async () => {
        mockDb.nis2ExternalAssessment.findFirst.mockResolvedValue(null);
        await expect(createNis2ExternalGapTask(admin(), 'asm-1', 'Q1')).rejects.toMatchObject({ status: 404 });
        expect(mockCreateTask).not.toHaveBeenCalled();
    });

    it('refuses anybody but an administrator before the evaluation is read', async () => {
        await expect(
            createNis2ExternalGapTask(makeRequestContext('EDITOR'), 'asm-1', 'Q1'),
        ).rejects.toMatchObject({ status: 403 });
        expect(mockGetEvaluation).not.toHaveBeenCalled();
    });
});
