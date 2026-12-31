/**
 * A cut-off test (Infleqt Audit 7e, part 2), against a real database: the design's worked
 * examples of section 8.2 through an imported file, a document added from the paper, one
 * number that is two documents, what the figures keep after the client's rows are removed,
 * a conclusion and its review, and who may not.
 */
import { randomUUID } from 'crypto';
import type { PrismaClient } from '@prisma/client';

jest.mock('@/app-layer/jobs/queue', () => ({ enqueue: jest.fn(async () => ({ id: 'j' })) }));
jest.mock('@/lib/audit-datasets/quiet-hours', () => jest.requireActual('../helpers/dataset-work').hours);
jest.mock('@/app-layer/services/upload-disk-room', () => jest.requireActual('../helpers/dataset-work').disk);

import { Role } from '@prisma/client';
import { prismaTestClient } from '../helpers/db';
import { resetMachine } from '../helpers/dataset-work';
import { inventoryWorld, refusal } from '../helpers/inventory-world';
import { ConcludeInventoryCountSchema, MakeCutoffTestSchema, RecordCutoffCheckSchema, ReviewInventoryCountSchema } from '@/app-layer/schemas/audit-inventory.schemas';
import { concludeCutoffTest, findCutoffDocument, getCutoffTest, listCutoffDocuments, listCutoffTests, makeCutoffTest, recordCutoffCheck, reviewCutoffTest, setCutoffTestAside, type CutoffTestView } from '@/app-layer/usecases/audit-inventory-cutoff';
import { deleteAuditDataset } from '@/app-layer/usecases/audit-datasets';

const prisma: PrismaClient = prismaTestClient();
jest.setTimeout(300_000);
const world = inventoryWorld(prisma);
const { A, COMPLIANCE, at, ctxOf, dataset, people } = world;

beforeAll(world.make);
afterEach(async () => {
    resetMachine();
    await world.clearWork();
});
afterAll(async () => {
    await world.clear();
    await prisma.$disconnect();
});

const END = '2025-12-31';
type Line = { itemCode: string; onDate: string; flow: string; quantity: string; amount: string | null; docNo: string | null };
const moves = (lines: Line[], tenantId = A) => dataset('STOCK_MOVEMENTS', lines, { tenantId, label: 'Moves', from: '2025-11-01', day: '2026-01-31' });

const DESIGN: Line[] = [
    { itemCode: 'A', onDate: '2026-01-02', flow: 'IN', quantity: '5', amount: '500', docNo: 'R-101' },
    { itemCode: 'A', onDate: '2025-12-30', flow: 'IN', quantity: '8', amount: '800', docNo: 'R-102' },
    { itemCode: 'B', onDate: '2026-01-03', flow: 'OUT', quantity: '-3', amount: '-300', docNo: 'S-201' },
    { itemCode: 'B', onDate: '2025-12-29', flow: 'OUT', quantity: '-4', amount: '-450', docNo: 'S-202' },
    { itemCode: 'C', onDate: '2025-12-30', flow: 'OUT', quantity: '-1', amount: '-100', docNo: 'S-203' },
    { itemCode: 'D', onDate: '2025-12-31', flow: 'IN', quantity: '5', amount: '500', docNo: '1001' },
    { itemCode: 'E', onDate: '2025-12-31', flow: 'IN', quantity: '4', amount: '400', docNo: '1001' },
    { itemCode: 'F', onDate: '2025-12-31', flow: 'IN', quantity: '1', amount: '10', docNo: null },
    { itemCode: 'G', onDate: '2025-11-30', flow: 'IN', quantity: '1', amount: '10', docNo: 'R-001' },
];

const make = (datasetId: string, more: object = {}, tenantId = A) =>
    makeCutoffTest(ctxOf(tenantId), MakeCutoffTestSchema.parse({ auditId: at[tenantId]!.audit, datasetId, periodEndOn: END, commandKey: randomUUID(), ...more }));
const check = (test: CutoffTestView, docNo: string, flow: 'IN' | 'OUT', bookedOn: string | null, movedOn: string | null, more: object = {}, ctx = ctxOf()) =>
    recordCutoffCheck(ctx, test.id, RecordCutoffCheckSchema.parse({ docNo, flow, bookedOn, movedOn, notProduced: movedOn === null, after: 0, commandKey: randomUUID(), ...more }));

describe('the worked examples', () => {
    it('freezes the window and what is in it', async () => {
        const test = await make(await moves(DESIGN));
        expect(test).toMatchObject({ fromOn: '2025-12-24', toOn: '2026-01-07', periodEndOn: END, linesWithoutNumber: 1, linesWithoutNumberValue: '10', warnings: ['DATA_ENDS_EARLIER', 'LINES_WITHOUT_NUMBER'] });
        expect(test.inScope).toEqual({
            IN: { BEFORE: { documents: 2, value: '1700', withoutValue: 0 }, AFTER: { documents: 1, value: '500', withoutValue: 0 } },
            OUT: { BEFORE: { documents: 2, value: '550', withoutValue: 0 }, AFTER: { documents: 1, value: '300', withoutValue: 0 } },
        });
        const { documents } = await listCutoffDocuments(ctxOf(), test.id, {});
        // Nearest to the period end first: 1001 on the day, then a day either side.
        expect(documents.map(({ docNo, bookedOn }) => `${docNo}@${bookedOn}`)).toEqual(['1001@2025-12-31', 'R-102@2025-12-30', 'S-203@2025-12-30', 'S-202@2025-12-29', 'R-101@2026-01-02', 'S-201@2026-01-03']);
        expect(documents[0]).toMatchObject({ lines: 2, value: '900', side: 'BEFORE', check: null });
    });

    it('comes to net −150, gross 2,050 and 4 errors; a receipt nobody booked makes it +50, 2,250 and 5', async () => {
        const test = await make(await moves(DESIGN));
        await check(test, 'R-101', 'IN', '2026-01-02', '2025-12-30');
        await check(test, 'R-102', 'IN', '2025-12-30', '2026-01-02');
        await check(test, 'S-201', 'OUT', '2026-01-03', '2025-12-31');
        await check(test, 'S-202', 'OUT', '2025-12-29', '2026-01-02');
        const { test: four } = await check(test, 'S-203', 'OUT', '2025-12-30', '2025-12-30');
        expect(four.figures).toMatchObject({ errors: 4, net: '-150', gross: '2050', checked: { documents: 5, value: '2150' } });
        const { check: added, test: five } = await check(test, 'R-900', 'IN', null, '2025-12-30', { wrongValue: '200' });
        expect(added).toMatchObject({ outcome: 'NOT_BOOKED', correction: '200', lineCount: null });
        expect(five.figures).toMatchObject({ errors: 5, net: '50', gross: '2250', notBooked: 1 });
        expect(five.notBooked.map(({ docNo }) => docNo)).toEqual(['R-900']);
    });

    it('number 1001 is two documents with 400 of its 900 wrong: −400', async () => {
        const test = await make(await moves(DESIGN));
        const { check: done } = await check(test, '1001', 'IN', END, '2026-01-02', { severalDocuments: true, wrongValue: '400' });
        expect(done).toMatchObject({ lineCount: 2, bookedValue: '900', outcome: 'BOOKED_TOO_EARLY', correction: '-400' });
    });

    it('reads the lines and the value from the file, never from the request, and finds a document booked far from the window', async () => {
        const test = await make(await moves(DESIGN));
        expect((await findCutoffDocument(ctxOf(), test.id, { docNo: 'R-001', flow: 'IN' })).documents).toMatchObject([{ bookedOn: '2025-11-30', lines: 1, value: '10', side: 'BEFORE' }]);
        expect(await refusal(check(test, 'R-101', 'IN', '2026-01-05', END))).toEqual([404, null]);
        expect(await refusal(check(test, 'R-101', 'IN', null, END, { wrongValue: '1' }))).toEqual([409, 'DOCUMENT_IN_FILE']);
        expect(await refusal(check(test, 'R-101', 'IN', '2026-01-02', END, { wrongValue: '1' }))).toEqual([400, 'WRONG_VALUE_NEEDS_SEVERAL']);
        expect(await refusal(check(test, '1001', 'IN', END, END, { severalDocuments: true, wrongValue: '901' }))).toEqual([400, 'WRONG_VALUE_TOO_LARGE']);
    });

    it('a correction is the next check, the last one counts, and one sent on an old page is refused', async () => {
        const test = await make(await moves(DESIGN));
        await check(test, 'R-101', 'IN', '2026-01-02', '2025-12-30');
        expect(await refusal(check(test, 'R-101', 'IN', '2026-01-02', '2026-01-02'))).toEqual([409, 'CHECK_CHANGED']);
        const { test: after } = await check(test, 'R-101', 'IN', '2026-01-02', '2026-01-02', { after: 1 });
        expect(after.figures).toMatchObject({ errors: 0, net: '0', checked: { documents: 1 } });
        const { documents } = await listCutoffDocuments(ctxOf(), test.id, {});
        expect(documents.find(({ docNo }) => docNo === 'R-101')).toMatchObject({ checks: 2, check: { ordinal: 2, outcome: 'RIGHT_SIDE' } });
    });

    it('the same request sent again answers with the first; another one under its key is refused', async () => {
        const id = await moves(DESIGN);
        const body = { commandKey: randomUUID() };
        const first = await make(id, body);
        expect((await make(id, body)).id).toBe(first.id);
        expect(await refusal(make(id, { ...body, daysAfter: 9 }))).toEqual([409, 'COMMAND_KEY_REUSED']);
    });
});

describe('what stands after the rows are removed', () => {
    it('keeps every figure, says the documents cannot be read, and takes no more checks', async () => {
        const id = await moves(DESIGN);
        const test = await make(id);
        await check(test, 'R-101', 'IN', '2026-01-02', '2025-12-30');
        await check(test, 'R-900', 'IN', null, '2025-12-30', { wrongValue: '200' });
        await prisma.auditDatasetMovementRow.deleteMany({ where: { tenantId: A, datasetId: id } });
        await prisma.auditDataset.update({ where: { id }, data: { linesRemovedAt: new Date(), linesRemovedByUserId: people.ann } });
        const kept = await getCutoffTest(ctxOf(), test.id);
        expect(kept).toMatchObject({ documentsReadable: false, inScope: test.inScope, figures: { errors: 2, net: '700', gross: '700' }, can: { record: false } });
        expect(await listCutoffDocuments(ctxOf(), test.id, {})).toEqual({ documents: [], nextAfter: null, unreadable: 'DATASET_LINES_REMOVED' });
        expect(await refusal(check(test, 'R-102', 'IN', '2025-12-30', '2025-12-30'))).toEqual([409, 'DATASET_LINES_REMOVED']);
    });

    it('a file with a live test is not deleted', async () => {
        const id = await moves(DESIGN);
        await make(id);
        expect(await refusal(deleteAuditDataset(ctxOf(), id))).toEqual([409, 'DATASET_IN_USE']);
    });
});

describe('the window and the file', () => {
    it('refuses a window over 31 days a side, except as far as a count, and a file with no document numbers', async () => {
        const id = await moves(DESIGN);
        expect(await refusal(make(id, { daysAfter: 32 }))).toEqual([400, 'DAYS_INVALID']);
        const plain = await moves(DESIGN.map((line) => ({ ...line, docNo: null })));
        expect(await refusal(make(plain))).toEqual([409, 'DOCUMENT_NUMBER_MISSING']);
    });

    it('says when nothing after the period end is in the file', async () => {
        const id = await dataset('STOCK_MOVEMENTS', DESIGN.filter(({ onDate }) => onDate <= END), { label: 'December', from: '2025-11-01', day: END });
        expect((await make(id)).warnings).toEqual(['NOTHING_AFTER_PERIOD_END', 'LINES_WITHOUT_NUMBER']);
    });
});

describe('a conclusion and its review', () => {
    it('is given on what was read, made out of date by a later check, and reviewed by another person only', async () => {
        const test = await make(await moves(DESIGN));
        await check(test, 'R-101', 'IN', '2026-01-02', '2025-12-30');
        const read = await getCutoffTest(ctxOf(), test.id);
        const concluded = await concludeCutoffTest(ctxOf(), test.id, ConcludeInventoryCountSchema.parse({ conclusion: 'One receipt was booked too late.', standsOn: read.standsOn, after: 0, commandKey: randomUUID() }));
        expect(concluded.conclusions[0]).toMatchObject({ text: 'One receipt was booked too late.', figures: { errors: 1, net: '500', periodEndOn: END } });
        expect(concluded.can.review).toBe(false);
        expect(await refusal(reviewCutoffTest(ctxOf(), test.id, ReviewInventoryCountSchema.parse({ conclusion: 1, commandKey: randomUUID() })))).toEqual([403, 'OWN_CONCLUSION']);
        const boris = ctxOf(A, Role.ADMIN, { userId: people.boris });
        const reviewed = await reviewCutoffTest(boris, test.id, ReviewInventoryCountSchema.parse({ conclusion: 1, commandKey: randomUUID() }));
        expect(reviewed.conclusions[0]!.review).not.toBeNull();
        const { test: later } = await check(test, 'R-102', 'IN', '2025-12-30', '2025-12-30');
        expect(later.conclusionOutOfDate).toBe(true);
        expect(await refusal(concludeCutoffTest(ctxOf(), test.id, ConcludeInventoryCountSchema.parse({ conclusion: 'Again', standsOn: read.standsOn, after: 2, commandKey: randomUUID() })))).toEqual([409, 'RESULTS_CHANGED']);
    });

    it('set aside, it takes nothing more and frees its file', async () => {
        const id = await moves(DESIGN);
        const test = await make(id);
        const aside = await setCutoffTestAside(ctxOf(), test.id, { setAside: { code: 'WRONG_DATA', note: null } });
        expect(aside.setAside).toMatchObject({ code: 'WRONG_DATA' });
        expect(await refusal(check(test, 'R-101', 'IN', '2026-01-02', END))).toEqual([409, 'CUTOFF_SET_ASIDE']);
        expect((await listCutoffTests(ctxOf(), at[A]!.audit)).tests[0]).toMatchObject({ setAside: true, number: 1 });
        await deleteAuditDataset(ctxOf(), id);
    });
});

describe('who may not', () => {
    it('Inflect Compliance, and a reader who does no fieldwork', async () => {
        const id = await moves(DESIGN, COMPLIANCE);
        expect(await refusal(make(id, {}, COMPLIANCE))).toEqual([403, 'NOT_IN_EDITION']);
        expect(await refusal(listCutoffTests(ctxOf(COMPLIANCE), at[COMPLIANCE]!.audit))).toEqual([403, 'NOT_IN_EDITION']);
        const test = await make(await moves(DESIGN));
        expect(await refusal(check(test, 'R-101', 'IN', '2026-01-02', END, {}, ctxOf(A, Role.READER)))).toEqual([403, 'NOT_FIELDWORK']);
    });
});
