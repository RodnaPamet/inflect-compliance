/**
 * Controls and saved questionnaire answers as knowledge sources (vector store
 * 2.5): the text each is indexed as, how a saved answer is cited, and the two
 * enqueue helpers. The database half, which rows are read and when each is
 * queued, is tests/integration/knowledge-index-control-and-answer-source.test.ts.
 */
const queued: Array<{ name: string; payload: Record<string, unknown> }> = [];
let failAt = Infinity;
jest.mock('@/app-layer/jobs/queue', () => ({
    enqueue: jest.fn(async (name: string, payload: Record<string, unknown>) => {
        if (queued.length >= failAt) throw new Error('redis is away');
        queued.push({ name, payload });
        return { id: `job-${queued.length}` };
    }),
}));

import { enqueueKnowledgeIndexForControls, enqueueKnowledgeIndexForLibraryAnswers } from '@/app-layer/jobs/knowledge-index-enqueue';
import { scanInjection } from '@/app-layer/ai/guard/injection-scanner';
import { controlIndexText, KNOWLEDGE_CITATIONS, KNOWLEDGE_SOURCES } from '@/app-layer/services/knowledge-sources';
import type { PrismaTx } from '@/lib/db-context';

import { makeRequestContext } from '../helpers/make-context';

const ctx = makeRequestContext('ADMIN');

/** A library holding exactly these rows, each the newest answer to its question. */
const libraryOf = (rows: Array<{ id: string; questionText: string; answerText: string }>): PrismaTx =>
    ({
        questionnaireAnswerLibrary: { findFirst: async () => rows[0] ?? null, findMany: async () => rows },
    }) as unknown as PrismaTx;

describe('a control is indexed as its heading and its labelled fields', () => {
    const control = { code: 'A.5.1', name: 'Access policy', objective: null, successCriteria: null, testingMethodology: null };

    it('labels each field it holds, one paragraph each, and strips markup', () => {
        expect(
            controlIndexText({
                ...control,
                objective: '<p>Only the people who need access have it.</p>',
                successCriteria: 'Reviewed quarterly.',
                testingMethodology: 'Sample five accounts.',
            }),
        ).toBe(
            [
                'Control A.5.1 Access policy',
                'Objective: Only the people who need access have it.',
                'Success criteria: Reviewed quarterly.',
                'Testing methodology: Sample five accounts.',
            ].join('\n\n'),
        );
    });

    it('leaves out a field that holds nothing, and a code it does not have', () => {
        expect(controlIndexText({ ...control, objective: '<p> </p>' })).toBe('Control A.5.1 Access policy');
        expect(controlIndexText({ ...control, code: ' ', successCriteria: 'Reviewed.' })).toBe('Control Access policy\n\nSuccess criteria: Reviewed.');
    });
});

describe('a saved answer is indexed with its question', () => {
    const read = (answerText: string) =>
        KNOWLEDGE_SOURCES.QuestionnaireAnswerLibrary(libraryOf([{ id: 'a1', questionText: 'Do you test backups?', answerText }]), ctx, 'a1');

    it('an answer alone often reads “Yes, annually”, so the question travels with it', async () => {
        expect(await read('Yes, annually.')).toEqual({ indexable: true, text: 'Do you test backups?\n\nYes, annually.' });
    });

    it('its passage is not one the content guard stops the assistant on, as a label before the answer was', async () => {
        const read1 = await read('Yes, annually.');
        const asReturned = (text: string) => JSON.stringify({ hits: [{ text }] }, null, 2);
        expect(read1.indexable && 'text' in read1 && scanInjection(asReturned(read1.text)).verdict).toBe('clean');
        expect(scanInjection(asReturned('Question: Do you test backups?\n\nAnswer: Yes, annually.')).ruleIds).toEqual(['inj.answer_steering.option_directive']);
    });

    it('an empty answer answers nothing, so nothing is indexed', async () => {
        expect(await read('  ')).toEqual({ indexable: false, reason: 'NO_INLINE_TEXT' });
    });

    it('is cited by its question, cut to a title’s length', async () => {
        const long = `Describe ${'very '.repeat(60)}long controls`;
        const rows = [
            { id: 'a1', questionText: 'Do you test backups?', answerText: 'Yes.' },
            { id: 'a2', questionText: long, answerText: 'Yes.' },
        ];
        const cited = await KNOWLEDGE_CITATIONS.QuestionnaireAnswerLibrary(libraryOf(rows), ctx, ['a1', 'a2']);
        expect(cited.get('a1')).toEqual({ kind: 'questionnaire-answer', id: 'a1', title: 'Do you test backups?', version: null });
        const title = cited.get('a2')?.title ?? '';
        expect(title).toHaveLength(160);
        expect(title).toBe(`${long.slice(0, 159)}…`);
    });
});

describe('the enqueue helpers', () => {
    const SWITCHES = {
        VECTOR_STORE_BACKEND: 'pgvector',
        AI_EMBED_LOCAL_BASE_URL: 'http://127.0.0.1:8089',
        AI_EMBED_LOCAL_MODEL: 'intfloat/multilingual-e5-small',
        AI_EMBED_LOCAL_DIMENSIONS: '384',
    } as const;
    const saved: Record<string, string | undefined> = {};
    beforeEach(() => {
        queued.length = 0;
        failAt = Infinity;
        for (const [k, v] of Object.entries(SWITCHES)) {
            saved[k] = process.env[k];
            process.env[k] = v;
        }
    });
    afterEach(() => {
        for (const [k, v] of Object.entries(saved)) {
            if (v === undefined) delete process.env[k];
            else process.env[k] = v;
        }
    });

    it.each([
        ['Control', enqueueKnowledgeIndexForControls],
        ['QuestionnaireAnswerLibrary', enqueueKnowledgeIndexForLibraryAnswers],
    ] as const)('%s: queues each row once and passes over what has no id', async (sourceModel, enqueueRows) => {
        const r = await enqueueRows({ tenantId: 't1', requestId: 'r1' }, ['x', null, 'y', 'x', undefined]);
        expect(r).toEqual({ enqueued: 2 });
        expect(queued).toEqual(
            ['x', 'y'].map((sourceId) => ({ name: 'knowledge-index', payload: { tenantId: 't1', sourceModel, sourceId, requestId: 'r1' } })),
        );
    });

    it('queues nothing while the index is off', async () => {
        delete process.env.VECTOR_STORE_BACKEND;
        const r = await enqueueKnowledgeIndexForControls({ tenantId: 't1' }, ['x']);
        expect(r.enqueued).toBe(0);
        expect(r.skipped).toBeDefined();
        expect(queued).toEqual([]);
    });

    it('stops at the first row the queue refuses, says so, and never throws at the write that called it', async () => {
        failAt = 1;
        const r = await enqueueKnowledgeIndexForControls({ tenantId: 't1' }, ['x', 'y', 'z']);
        expect(r.enqueued).toBe(1);
        expect(r.skipped).toMatchObject({ enqueued: false });
        expect(queued.map((q) => q.payload.sourceId)).toEqual(['x']);
    });
});
