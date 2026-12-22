/**
 * What a vendor-assessment template question STORES, and the edges of the
 * authoring verbs the other template suites leave unread.
 *
 *   • a choice question keeps its options (points only where given) and no
 *     scale; a scale question its scale (end labels sanitised) and no options
 *   • an option with no string value collides with another one
 *   • a draft edit keeps the fields it does not name, and clears a
 *     description given as empty
 *   • a clone copies the description, clears it, or replaces it, as asked
 *   • the reads refuse a caller without read access, and a missing template
 *
 * Prisma is mocked through `runInTenantContext`; the sanitiser is a marker
 * so each assertion can see which strings passed through it.
 */

const mockTx = {
    vendorAssessmentTemplate: {
        create: jest.fn(),
        findFirst: jest.fn(),
        findMany: jest.fn(),
        updateMany: jest.fn(),
    },
    vendorAssessmentTemplateSection: {
        create: jest.fn(),
        findFirst: jest.fn(),
        update: jest.fn(),
        aggregate: jest.fn(),
    },
    vendorAssessmentTemplateQuestion: {
        create: jest.fn(),
        findFirst: jest.fn(),
        update: jest.fn(),
        aggregate: jest.fn(),
    },
};

jest.mock('@/lib/db-context', () => ({
    runInTenantContext: jest.fn(
        async (_ctx: unknown, fn: (db: unknown) => Promise<unknown>) => fn(mockTx),
    ),
}));

jest.mock('@/app-layer/events/audit', () => ({
    logEvent: jest.fn().mockResolvedValue(undefined),
}));

jest.mock('@/lib/security/sanitize', () => ({
    sanitizePlainText: jest.fn((s: string) => `[clean]${s.trim()}`),
}));

import { Prisma } from '@prisma/client';
import {
    addQuestion,
    addSection,
    cloneTemplate,
    createTemplate,
    getTemplateTree,
    listTemplates,
    updateQuestion,
    updateSection,
} from '@/app-layer/usecases/vendor-assessment-template';
import { getPermissionsForRole } from '@/lib/permissions';

function makeCtx(opts: { canRead?: boolean; canWrite?: boolean } = {}) {
    const base = getPermissionsForRole('ADMIN');
    const canRead = opts.canRead ?? true;
    const canWrite = opts.canWrite ?? true;
    return {
        requestId: 'req-1',
        userId: 'user-1',
        tenantId: 'tenant-1',
        role: 'ADMIN' as const,
        permissions: {
            canRead,
            canWrite,
            canAdmin: false,
            canAudit: false,
            canExport: false,
        },
        appPermissions: { ...base, vendors: { ...base.vendors, view: canRead, edit: canWrite, create: canWrite } },
    } as never;
}

const DRAFT = { isPublished: false, name: 'Security questionnaire' };

beforeEach(() => {
    jest.clearAllMocks();
    for (const model of Object.values(mockTx)) {
        for (const fn of Object.values(model)) (fn as jest.Mock).mockReset();
    }
});

function sectionFound() {
    mockTx.vendorAssessmentTemplateSection.findFirst.mockResolvedValueOnce({
        id: 's-1',
        templateId: 't-1',
        template: DRAFT,
    });
}

function createdQuestionData(): Record<string, unknown> {
    return mockTx.vendorAssessmentTemplateQuestion.create.mock.calls[0][0].data;
}

describe('createTemplate', () => {
    it('makes a tenant template unless told it is global', async () => {
        mockTx.vendorAssessmentTemplate.create.mockResolvedValueOnce({ id: 't-1', name: 'n' });
        await createTemplate(makeCtx(), { key: 'sec', name: 'Security' });
        expect(mockTx.vendorAssessmentTemplate.create.mock.calls[0][0].data.isGlobal).toBe(false);
    });
});

describe('addSection', () => {
    it('stores no weight when none is given, and sanitises a description', async () => {
        mockTx.vendorAssessmentTemplate.findFirst.mockResolvedValueOnce({ id: 't-1', ...DRAFT });
        mockTx.vendorAssessmentTemplateSection.create.mockResolvedValueOnce({ id: 's-1', title: 't' });

        await addSection(makeCtx(), 't-1', { title: 'Access', description: ' who can sign in ', sortOrder: 4 });

        const data = mockTx.vendorAssessmentTemplateSection.create.mock.calls[0][0].data;
        expect(data.description).toBe('[clean]who can sign in');
        expect(data.weight).toBeNull();
        expect(data.sortOrder).toBe(4);
        expect(mockTx.vendorAssessmentTemplateSection.aggregate).not.toHaveBeenCalled();
    });

    it('places the first section of an empty template at position 0', async () => {
        mockTx.vendorAssessmentTemplate.findFirst.mockResolvedValueOnce({ id: 't-1', ...DRAFT });
        mockTx.vendorAssessmentTemplateSection.aggregate.mockResolvedValueOnce({ _max: { sortOrder: null } });
        mockTx.vendorAssessmentTemplateSection.create.mockResolvedValueOnce({ id: 's-1', title: 't' });

        await addSection(makeCtx(), 't-1', { title: 'Access' });

        expect(mockTx.vendorAssessmentTemplateSection.create.mock.calls[0][0].data.sortOrder).toBe(0);
    });
});

describe('addQuestion — what a question stores', () => {
    it('refuses a section that does not exist', async () => {
        mockTx.vendorAssessmentTemplateSection.findFirst.mockResolvedValueOnce(null);
        await expect(
            addQuestion(makeCtx(), 's-x', { prompt: 'Q', answerType: 'YES_NO' } as never),
        ).rejects.toThrow('Section not found');
        expect(mockTx.vendorAssessmentTemplateQuestion.create).not.toHaveBeenCalled();
    });

    it('refuses a section whose template is gone', async () => {
        mockTx.vendorAssessmentTemplateSection.findFirst.mockResolvedValueOnce({
            id: 's-1',
            templateId: 't-1',
            template: null,
        });
        await expect(
            addQuestion(makeCtx(), 's-1', { prompt: 'Q', answerType: 'YES_NO' } as never),
        ).rejects.toThrow('Template not found');
    });

    it('treats two options with no string value as the same option', async () => {
        await expect(
            addQuestion(makeCtx(), 's-1', {
                prompt: 'Pick',
                answerType: 'SINGLE_SELECT',
                optionsJson: [{ label: 'A' }, { label: 'B' }],
            } as never),
        ).rejects.toThrow('Two options of this question are the same');
        expect(mockTx.vendorAssessmentTemplateSection.findFirst).not.toHaveBeenCalled();
    });

    it('keeps an option its points only when they were given', async () => {
        sectionFound();
        mockTx.vendorAssessmentTemplateQuestion.create.mockResolvedValueOnce({ id: 'q-1' });

        await addQuestion(makeCtx(), 's-1', {
            prompt: 'Do you encrypt backups?',
            answerType: 'SINGLE_SELECT',
            optionsJson: [
                { label: ' Yes ', value: 'yes', points: 0 },
                { label: 'No', value: 'no' },
            ],
            sortOrder: 2,
        } as never);

        const data = createdQuestionData();
        expect(data.optionsJson).toEqual([
            { label: '[clean]Yes', value: 'yes', points: 0 },
            { label: '[clean]No', value: 'no' },
        ]);
        expect(data.scaleConfigJson).toBe(Prisma.DbNull);
        expect(data.required).toBe(true);
        expect(data.sortOrder).toBe(2);
        expect(mockTx.vendorAssessmentTemplateQuestion.aggregate).not.toHaveBeenCalled();
    });

    it('stores a scale with its end labels sanitised, and no options', async () => {
        sectionFound();
        mockTx.vendorAssessmentTemplateQuestion.aggregate.mockResolvedValueOnce({ _max: { sortOrder: 3 } });
        mockTx.vendorAssessmentTemplateQuestion.create.mockResolvedValueOnce({ id: 'q-1' });

        await addQuestion(makeCtx(), 's-1', {
            prompt: 'How mature is your patching?',
            answerType: 'SCALE',
            scaleConfigJson: { min: 1, max: 5, labels: [' Ad hoc ', 'Automated'] },
            optionsJson: [{ label: 'stray', value: 'stray' }],
            required: false,
            riskPointsJson: { '1': 10 },
        } as never);

        const data = createdQuestionData();
        expect(data.scaleConfigJson).toEqual({ min: 1, max: 5, labels: ['[clean]Ad hoc', '[clean]Automated'] });
        expect(data.optionsJson).toBe(Prisma.DbNull);
        expect(data.required).toBe(false);
        expect(data.riskPointsJson).toEqual({ '1': 10 });
        expect(data.sortOrder).toBe(4);
    });

    it('stores a scale with no labels as just its ends', async () => {
        sectionFound();
        mockTx.vendorAssessmentTemplateQuestion.aggregate.mockResolvedValueOnce({ _max: { sortOrder: null } });
        mockTx.vendorAssessmentTemplateQuestion.create.mockResolvedValueOnce({ id: 'q-1' });

        await addQuestion(makeCtx(), 's-1', {
            prompt: 'Rate it',
            answerType: 'SCALE',
            scaleConfigJson: { min: 0, max: 10 },
        } as never);

        expect(createdQuestionData().scaleConfigJson).toEqual({ min: 0, max: 10 });
        expect(createdQuestionData().sortOrder).toBe(0);
    });
});

describe('updateSection — a partial edit', () => {
    function found() {
        mockTx.vendorAssessmentTemplateSection.findFirst.mockResolvedValueOnce({
            id: 's-1',
            title: 'Access',
            template: DRAFT,
        });
        mockTx.vendorAssessmentTemplateSection.update.mockResolvedValueOnce({ id: 's-1', title: 'Access' });
    }

    it('clears a description given as empty, and changes the weight', async () => {
        found();
        await updateSection(makeCtx(), 't-1', 's-1', { description: '', weight: 3 });
        expect(mockTx.vendorAssessmentTemplateSection.update.mock.calls[0][0].data).toEqual({
            description: null,
            weight: 3,
        });
    });

    it('sanitises a new description', async () => {
        found();
        await updateSection(makeCtx(), 't-1', 's-1', { description: ' New words ' });
        expect(mockTx.vendorAssessmentTemplateSection.update.mock.calls[0][0].data).toEqual({
            description: '[clean]New words',
        });
    });
});

describe('updateQuestion — judged as it will be stored', () => {
    function stored(question: Record<string, unknown>) {
        mockTx.vendorAssessmentTemplateQuestion.findFirst.mockResolvedValueOnce({
            id: 'q-1',
            optionsJson: null,
            scaleConfigJson: null,
            template: DRAFT,
            ...question,
        });
        mockTx.vendorAssessmentTemplateQuestion.update.mockResolvedValueOnce({ id: 'q-1' });
    }

    it('keeps the stored type and scale when the edit names neither', async () => {
        stored({ answerType: 'SCALE', scaleConfigJson: { min: 1, max: 3 } });

        await updateQuestion(makeCtx(), 't-1', 'q-1', { prompt: ' Reworded ', required: false, weight: 2 });

        expect(mockTx.vendorAssessmentTemplateQuestion.update.mock.calls[0][0].data).toEqual({
            answerType: 'SCALE',
            optionsJson: Prisma.DbNull,
            scaleConfigJson: { min: 1, max: 3 },
            prompt: '[clean]Reworded',
            required: false,
            weight: 2,
        });
    });

    it('refuses a stored scale whose ends an edit makes equal', async () => {
        stored({ answerType: 'SCALE', scaleConfigJson: { min: 1, max: 3 } });

        await expect(
            updateQuestion(makeCtx(), 't-1', 'q-1', { scaleConfigJson: { min: 3, max: 3 } }),
        ).rejects.toThrow('The lowest value of a scale must be below its highest value.');
        expect(mockTx.vendorAssessmentTemplateQuestion.update).not.toHaveBeenCalled();
    });
});

describe('cloneTemplate — the description', () => {
    const SOURCE = {
        id: 't-src',
        key: 'sec',
        version: 1,
        isGlobal: false,
        name: 'Security',
        description: 'Original words',
        sections: [],
        questions: [],
    };

    function cloneWith(input: Record<string, unknown>) {
        mockTx.vendorAssessmentTemplate.findFirst.mockResolvedValueOnce(SOURCE);
        mockTx.vendorAssessmentTemplate.create.mockResolvedValueOnce({ id: 't-new' });
        return cloneTemplate(makeCtx(), 't-src', { mode: 'NEW_KEY', key: 'sec-copy', ...input } as never);
    }

    function createdDescription(): unknown {
        return mockTx.vendorAssessmentTemplate.create.mock.calls[0][0].data.description;
    }

    it("keeps the source's description when none is given", async () => {
        await cloneWith({});
        expect(createdDescription()).toBe('Original words');
    });

    it('clears it when given null', async () => {
        await cloneWith({ description: null });
        expect(createdDescription()).toBeNull();
    });

    it('replaces it, sanitised, when given words', async () => {
        await cloneWith({ description: ' Fresh words ' });
        expect(createdDescription()).toBe('[clean]Fresh words');
    });

    it('refuses a source that does not exist', async () => {
        mockTx.vendorAssessmentTemplate.findFirst.mockResolvedValueOnce(null);
        await expect(
            cloneTemplate(makeCtx(), 't-gone', { mode: 'NEW_KEY', key: 'x' } as never),
        ).rejects.toThrow('Source template not found');
    });

    it('skips a question whose section the source does not carry', async () => {
        mockTx.vendorAssessmentTemplate.findFirst.mockResolvedValueOnce({
            ...SOURCE,
            sections: [{ id: 'sec-a', sortOrder: 0, title: 'A', description: null, weight: null }],
            questions: [
                {
                    sectionId: 'sec-a',
                    sortOrder: 0,
                    prompt: 'Kept',
                    answerType: 'TEXT',
                    required: true,
                    weight: 1,
                    optionsJson: [{ label: 'x', value: 'x' }],
                    scaleConfigJson: { min: 1, max: 2 },
                    riskPointsJson: { x: 1 },
                },
                {
                    sectionId: 'sec-orphan',
                    sortOrder: 1,
                    prompt: 'Orphan',
                    answerType: 'TEXT',
                    required: true,
                    weight: 1,
                    optionsJson: null,
                    scaleConfigJson: null,
                    riskPointsJson: null,
                },
            ],
        });
        mockTx.vendorAssessmentTemplate.create.mockResolvedValueOnce({ id: 't-new' });
        mockTx.vendorAssessmentTemplateSection.create.mockResolvedValueOnce({ id: 'sec-new' });

        await cloneTemplate(makeCtx(), 't-src', { mode: 'NEW_KEY', key: 'sec-copy' } as never);

        expect(mockTx.vendorAssessmentTemplateQuestion.create).toHaveBeenCalledTimes(1);
        const data = mockTx.vendorAssessmentTemplateQuestion.create.mock.calls[0][0].data;
        expect(data).toMatchObject({
            sectionId: 'sec-new',
            prompt: 'Kept',
            optionsJson: [{ label: 'x', value: 'x' }],
            scaleConfigJson: { min: 1, max: 2 },
            riskPointsJson: { x: 1 },
        });
    });
});

describe('the reads', () => {
    it('getTemplateTree refuses a caller without read access', async () => {
        await expect(getTemplateTree(makeCtx({ canRead: false }), 't-1')).rejects.toThrow('No read access');
        expect(mockTx.vendorAssessmentTemplate.findFirst).not.toHaveBeenCalled();
    });

    it('getTemplateTree answers 404 for a template this tenant does not hold', async () => {
        mockTx.vendorAssessmentTemplate.findFirst.mockResolvedValueOnce(null);
        await expect(getTemplateTree(makeCtx(), 't-x')).rejects.toThrow('Template not found');
    });

    it('getTemplateTree returns the tree in order', async () => {
        const tree = { id: 't-1', sections: [], questions: [] };
        mockTx.vendorAssessmentTemplate.findFirst.mockResolvedValueOnce(tree);
        await expect(getTemplateTree(makeCtx(), 't-1')).resolves.toBe(tree);
        expect(mockTx.vendorAssessmentTemplate.findFirst.mock.calls[0][0].include).toEqual({
            sections: { orderBy: { sortOrder: 'asc' } },
            questions: { orderBy: { sortOrder: 'asc' } },
        });
    });

    it('listTemplates refuses a caller without read access', async () => {
        await expect(listTemplates(makeCtx({ canRead: false }))).rejects.toThrow('No read access');
    });

    it("listTemplates reads each key's latest version, most recently changed first", async () => {
        mockTx.vendorAssessmentTemplate.findMany.mockResolvedValueOnce([]);
        await listTemplates(makeCtx());
        const args = mockTx.vendorAssessmentTemplate.findMany.mock.calls[0][0];
        expect(args.where).toEqual({ tenantId: 'tenant-1', isLatestVersion: true });
        expect(args.orderBy).toEqual({ updatedAt: 'desc' });
    });
});
