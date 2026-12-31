/**
 * A finding or a request from inventory exceptions (Infleqt Audit 7f, part 1), against
 * a real database.
 *
 *   - One act makes one finding or one draft request, and links every exception to it,
 *     in one transaction: a refused link leaves neither.
 *   - Nothing is raised twice while what holds it stands; a finding in the bin no
 *     longer holds it, and a finding after a request is allowed.
 *   - Sent again after a lost answer it is the first one; the key used for anything else
 *     is refused.
 *   - What is no exception, a closed audit, a Compliance workspace and a reader are refused.
 *   - The audit trail names ids and a count, never an item.
 */
import { randomUUID } from 'crypto';
import { Role, type PrismaClient } from '@prisma/client';

jest.mock('@/app-layer/jobs/queue', () => ({ enqueue: jest.fn(async () => ({ id: 'j' })) }));
jest.mock('@/lib/audit-datasets/quiet-hours', () => jest.requireActual('../helpers/dataset-work').hours);
jest.mock('@/app-layer/services/upload-disk-room', () => jest.requireActual('../helpers/dataset-work').disk);

import { prismaTestClient } from '../helpers/db';
import { resetMachine } from '../helpers/dataset-work';
import { inventoryWorld, refusal, refusalDetails, type StockLine } from '../helpers/inventory-world';
import { clearAllRateLimits } from '@/lib/security/rate-limit';
import { AuditInventoryReadRepository } from '@/app-layer/repositories/AuditInventoryReadRepository';
import { AuditInventoryExceptionLinkRepository } from '@/app-layer/repositories/AuditInventoryExceptionLinkRepository';
import { startInventoryCount, type CountView } from '@/app-layer/usecases/audit-inventory-counts';
import { recordInventoryEntry } from '@/app-layer/usecases/audit-inventory-counting';
import { makeInventoryRun } from '@/app-layer/usecases/audit-inventory-runs';
import { recordLedgerBalance } from '@/app-layer/usecases/audit-inventory-ledger';
import { makeCutoffTest, recordCutoffCheck, setCutoffTestAside } from '@/app-layer/usecases/audit-inventory-cutoff';
import { deleteAuditDataset } from '@/app-layer/usecases/audit-datasets';
import { listInventoryFollowUps, raiseInventoryFollowUp } from '@/app-layer/usecases/audit-inventory-follow-ups';
import { MakeCutoffTestSchema, MakeInventoryRunSchema, RaiseInventoryFollowUpSchema, RecordCutoffCheckSchema, RecordInventoryEntrySchema, RecordLedgerBalanceSchema, StartInventoryCountSchema } from '@/app-layer/schemas/audit-inventory.schemas';
import type { RequestContext } from '@/app-layer/types';

const prisma: PrismaClient = prismaTestClient();
jest.setTimeout(180_000);
const world = inventoryWorld(prisma);
const { A, COMPLIANCE, at, ctxOf, dataset, stockList } = world;

beforeAll(async () => {
    await world.make();
    // A request's requester is a member doing fieldwork.
    await prisma.tenantMembership.createMany({ data: [{ tenantId: A, userId: world.people.ann, role: Role.ADMIN, status: 'ACTIVE' }, { tenantId: A, userId: world.people.boris, role: Role.EDITOR, status: 'ACTIVE' }] });
});
beforeEach(clearAllRateLimits);
afterEach(async () => {
    jest.restoreAllMocks();
    resetMachine();
    await world.clearWork();
});
// The world's request is number 1, written without its sequence; the next one is 2.
beforeEach(async () => {
    await prisma.auditEvidenceRequestSequence.upsert({
        where: { tenantId_auditId: { tenantId: A, auditId: at[A]!.audit } },
        create: { tenantId: A, auditId: at[A]!.audit, lastValue: 1 },
        update: { lastValue: 1 },
    });
});
afterAll(async () => {
    await world.clear();
    await prisma.$disconnect();
});

const ann = () => ctxOf(A);
/** An assistant: does fieldwork, reviews nothing. */
const boris = () => ctxOf(A, Role.EDITOR, { userId: world.people.boris });
const DAY = '2025-12-31';

const EXAMPLE: StockLine[] = ([
    ['A01', '120', '10'], ['A02', '1300', '20'], ['A03', '345', '10'], ['A04', '80', '10'], ['A05', '990', '10'], ['A06', '1400', '10'], ['A07', '515', '10'], ['A08', '50', '10'], ['A09', '700', '10'], ['A10', '200', '10'],
] as const).map(([itemCode, quantity, unitCost]) => ({ itemCode, quantity, unitCost, itemName: `Name of ${itemCode}`, unit: 'pcs' }));
const asItIs = AuditInventoryReadRepository.drawByValue.bind(AuditInventoryReadRepository);

/** A02, A03 and A05 differ from the book; A06 and A09 do not. */
async function countWithDifferences(): Promise<{ countId: string; idOf: (code: string) => string }> {
    jest.spyOn(AuditInventoryReadRepository, 'drawByValue').mockImplementation((db, ctx, from, size) => asItIs(db, ctx, from, size, { start: '4321.00' }));
    const view: CountView = await startInventoryCount(ann(), StartInventoryCountSchema.parse({
        auditId: at[A]!.audit, label: 'Year end', countedOn: DAY, countMoment: 'END_OF_DAY', commandKey: randomUUID(),
        draw: { method: 'VALUE', datasetId: await stockList(EXAMPLE), tolerable: '30000', certainty: 95 },
    }));
    const idOf = (code: string) => view.lines.find((line) => line.code === code)!.id;
    for (const [code, typed] of Object.entries({ A02: '1267.5', A03: '351.9', A05: '940.5', A06: '1400', A09: '700' })) {
        await recordInventoryEntry(ann(), view.id, RecordInventoryEntrySchema.parse({ lineId: idOf(code), kind: 'COUNTED', round: 1, knownParts: 0, typed, countedOn: DAY, commandKey: randomUUID() }));
    }
    return { countId: view.id, idOf };
}

const raising = (more: object) => RaiseInventoryFollowUpSchema.parse({ kind: 'FINDING', title: 'Differences between the count and the books (2 lines)', description: 'A02, A03', severity: 'MEDIUM', commandKey: randomUUID(), ...more });
const raise = (ctx: RequestContext, more: object) => raiseInventoryFollowUp(ctx, raising(more));
const ofLines = (countId: string, lineIds: string[], more: object = {}) => ({ source: 'COUNT_LINE', countId, lineIds, ...more });

describe('from a test count', () => {
    it('one act makes one finding, linked to every line, and the trail names no item', async () => {
        const { countId, idOf } = await countWithDifferences();
        const raised = await raise(ann(), ofLines(countId, [idOf('A02'), idOf('A03')]));
        expect(raised).toMatchObject({ kind: 'FINDING', requestId: null, requestNumber: null, raised: 2, replayed: false });
        const finding = await prisma.finding.findUniqueOrThrow({ where: { id: raised.findingId! } });
        expect(finding).toMatchObject({ auditId: at[A]!.audit, severity: 'MEDIUM', type: 'OBSERVATION', status: 'OPEN', sourceKind: 'AUDIT_INVENTORY', sourceRef: `count:${countId}`, raisedByUserId: world.people.ann, reviewState: 'DRAFT' });

        const listed = await listInventoryFollowUps(ann(), { findingId: raised.findingId! });
        expect(listed.followUps.map(({ itemCode, live, kind }) => [itemCode, live, kind]).sort()).toEqual([['A02', true, 'FINDING'], ['A03', true, 'FINDING']]);
        expect(listed.sources).toEqual([{ kind: 'COUNT', id: countId, number: 1, procedure: null, label: 'Year end', deleted: false, auditId: at[A]!.audit }]);

        const rows = await prisma.auditLog.findMany({ where: { tenantId: A, action: 'INVENTORY_FOLLOW_UP_RAISED' } });
        expect(rows).toHaveLength(1);
        expect(JSON.stringify(rows)).not.toMatch(/A0[23]/);
        expect(rows[0]!.detailsJson).toMatchObject({ kind: 'FINDING', source: 'COUNT_LINE', countId, exceptions: 2 });
    });

    it('is not raised twice while its finding stands, but may be asked of the client, and again once the finding is in the bin', async () => {
        const { countId, idOf } = await countWithDifferences();
        const first = await raise(ann(), ofLines(countId, [idOf('A02'), idOf('A03')]));
        expect(await refusal(raise(ann(), ofLines(countId, [idOf('A05'), idOf('A03')])))).toEqual([409, 'ALREADY_RAISED']);
        expect(await refusalDetails(raise(ann(), ofLines(countId, [idOf('A03')])))).toMatchObject({ findingId: first.findingId, held: 1 });

        const asked = await raise(ann(), ofLines(countId, [idOf('A03')], { kind: 'REQUEST', title: 'Please explain the difference', description: 'A03', severity: null }));
        expect(asked).toMatchObject({ kind: 'REQUEST', findingId: null, raised: 1, requestNumber: 2 });
        const request = await prisma.auditEvidenceRequest.findUniqueOrThrow({ where: { id: asked.requestId! }, include: { requesters: true, requestees: true } });
        expect(request).toMatchObject({ status: 'DRAFT', auditId: at[A]!.audit, createdByUserId: world.people.ann });
        expect([request.requesters.map(({ userId }) => userId), request.requestees]).toEqual([[world.people.ann], []]);
        expect(await refusal(raise(ann(), ofLines(countId, [idOf('A03')], { kind: 'REQUEST', severity: null })))).toEqual([409, 'ALREADY_RAISED']);

        await prisma.finding.update({ where: { id: first.findingId! }, data: { deletedAt: new Date() } });
        expect((await raise(ann(), ofLines(countId, [idOf('A03')]))).raised).toBe(1);
    });

    it('sent again is the first one; the same key for other lines, or by another person, is refused', async () => {
        const { countId, idOf } = await countWithDifferences();
        const input = raising(ofLines(countId, [idOf('A02')]));
        const first = await raiseInventoryFollowUp(ann(), input);
        expect(await raiseInventoryFollowUp(ann(), input)).toEqual({ ...first, replayed: true });
        expect(await refusal(raiseInventoryFollowUp(ann(), { ...input, lineIds: [idOf('A05')] } as typeof input))).toEqual([409, 'COMMAND_KEY_REUSED']);
        expect(await refusal(raiseInventoryFollowUp(boris(), input))).toEqual([409, 'COMMAND_KEY_REUSED']);
        expect(await prisma.finding.count({ where: { tenantId: A } })).toBe(1);
    });

    it('twice at once makes one', async () => {
        const { countId, idOf } = await countWithDifferences();
        const settled = await Promise.allSettled([raise(ann(), ofLines(countId, [idOf('A02')])), raise(ann(), ofLines(countId, [idOf('A02')]))]);
        expect(settled.filter(({ status }) => status === 'fulfilled')).toHaveLength(1);
        expect(await prisma.finding.count({ where: { tenantId: A } })).toBe(1);
    });

    it('refuses a line with no difference, one named twice, and one of another count, writing nothing', async () => {
        const { countId, idOf } = await countWithDifferences();
        expect(await refusal(raise(ann(), ofLines(countId, [idOf('A02'), idOf('A06')])))).toEqual([409, 'NOT_AN_EXCEPTION']);
        expect(await refusal(raise(ann(), ofLines(countId, [idOf('A02'), idOf('A02')])))).toEqual([400, 'NAMED_TWICE']);
        expect(await refusal(raise(ann(), ofLines(countId, ['no-such-line'])))).toEqual([404, null]);
        expect([await prisma.finding.count({ where: { tenantId: A } }), await prisma.auditInventoryExceptionLink.count({ where: { tenantId: A } })]).toEqual([0, 0]);
    });

    it('leaves neither finding nor link when the links cannot be written', async () => {
        const { countId, idOf } = await countWithDifferences();
        jest.spyOn(AuditInventoryExceptionLinkRepository, 'add').mockRejectedValueOnce(new Error('the disk is full'));
        await expect(raise(ann(), ofLines(countId, [idOf('A02')]))).rejects.toThrow('the disk is full');
        expect([await prisma.finding.count({ where: { tenantId: A } }), await prisma.auditInventoryExceptionLink.count({ where: { tenantId: A } })]).toEqual([0, 0]);
    });

    it('is refused in a completed audit, to a reader, and in a Compliance workspace; an assistant may raise and ask', async () => {
        const { countId, idOf } = await countWithDifferences();
        expect((await raise(boris(), ofLines(countId, [idOf('A02')]))).kind).toBe('FINDING');
        expect((await raise(boris(), ofLines(countId, [idOf('A02')], { kind: 'REQUEST', severity: null }))).kind).toBe('REQUEST');
        expect(await refusal(raise(ctxOf(A, Role.READER), ofLines(countId, [idOf('A03')])))).toEqual([403, 'NOT_FIELDWORK']);
        expect(await refusal(raise(ctxOf(COMPLIANCE), ofLines(countId, [idOf('A03')])))).toEqual([403, 'NOT_IN_EDITION']);
        expect(await refusal(listInventoryFollowUps(ctxOf(COMPLIANCE), { auditId: at[A]!.audit }))).toEqual([403, 'NOT_IN_EDITION']);
        await prisma.audit.update({ where: { id: at[A]!.audit }, data: { status: 'COMPLETED' } });
        expect(await refusal(raise(ann(), ofLines(countId, [idOf('A03')])))).toEqual([409, 'AUDIT_CLOSED']);
        expect(await prisma.finding.count({ where: { tenantId: A } })).toBe(1);
    });
});

describe('from a calculation', () => {
    const LIST = [
        { itemCode: 'КОД-1', quantity: '100', amount: '1200', itemName: 'Меден чайник', productGroup: 'Съдове', unit: 'бр' },
        { itemCode: 'КОД-2', quantity: '50', amount: '400', itemName: 'Тиган', productGroup: 'Съдове', unit: 'бр' },
        { itemCode: 'КОД-3', quantity: '3', amount: '900', itemName: 'Тенджера', productGroup: null, unit: 'бр' },
    ];
    async function valuation(): Promise<string> {
        const list = await stockList(LIST);
        const prices = await dataset('PRICE_LIST', [{ itemCode: 'КОД-1', unitPrice: '13.2', unit: 'бр' }, { itemCode: 'КОД-2', unitPrice: '18', unit: 'бр' }], { vatIncluded: true, label: 'Цени' });
        const run = await makeInventoryRun(ann(), MakeInventoryRunSchema.parse({
            auditId: at[A]!.audit, procedure: 'VALUATION', datasetId: list, groups: null, purchases: null, smallest: { amount: '1', percent: '0' }, commandKey: randomUUID(),
            selling: { from: 'PRICE_LIST', datasetId: prices, sellingCost: '5', completionCost: '0', vatRate: '20', discount: '0', later: { days: 90, used: true } },
        }));
        return run.id;
    }

    it('raises what it found, by its row, and the item is found again by its code; what it did not find is refused', async () => {
        const runId = await valuation();
        const raised = await raise(ann(), { source: 'RESULT', runId, rows: [{ outcome: 'ABOVE_SELLING_PRICE', rank: 1 }], title: 'Stock carried above selling price (1 item)' });
        expect(raised.raised).toBe(1);
        expect(await prisma.finding.findUniqueOrThrow({ where: { id: raised.findingId! } })).toMatchObject({ sourceRef: `run:${runId}` });
        const listed = await listInventoryFollowUps(ann(), { auditId: at[A]!.audit });
        expect(listed).toMatchObject({ truncated: false, followUps: [{ source: 'RESULT', runId, outcome: 'ABOVE_SELLING_PRICE', rank: 1, itemCode: 'КОД-1', live: true }] });
        expect(listed.sources).toMatchObject([{ kind: 'RUN', id: runId, number: 1, procedure: 'VALUATION' }]);
        expect(await refusal(raise(ann(), { source: 'RESULT', runId, rows: [{ outcome: 'NOT_TESTED', rank: 1 }] }))).toEqual([409, 'NOT_AN_EXCEPTION']);
        expect(await refusal(raise(ann(), { source: 'RESULT', runId, rows: [{ outcome: 'ABOVE_SELLING_PRICE', rank: 9 }] }))).toEqual([404, null]);
    });
});

describe('from the register', () => {
    // K-1 has no value, K-2 none in stock, K-3 shows nothing the register looks for.
    const LIST: StockLine[] = [
        { itemCode: 'K-1', quantity: '4', unitCost: null, itemName: 'Kettle', unit: 'pcs' },
        { itemCode: 'K-2', quantity: '0', unitCost: '5', itemName: 'Pan', unit: 'pcs' },
        { itemCode: 'K-3', quantity: '3', unitCost: '10', itemName: 'Pot', unit: 'pcs' },
    ];
    const ofItems = (datasetId: string, codes: string[], more: object = {}) => ({ source: 'ITEM', datasetId, codes, title: 'Items of the stock list without a value (2 items)', ...more });

    it('raises the items that show a look once, names none of them in the trail, and keeps the link when the list is deleted', async () => {
        const list = await stockList(LIST);
        const raised = await raise(ann(), ofItems(list, ['K-1', 'K-2']));
        expect(await prisma.finding.findUniqueOrThrow({ where: { id: raised.findingId! } })).toMatchObject({ sourceRef: `list:${list}` });
        expect(await refusal(raise(ann(), ofItems(list, ['K-3'])))).toEqual([409, 'NOT_AN_EXCEPTION']);
        expect(await refusal(raise(ann(), ofItems(list, ['K-2'])))).toEqual([409, 'ALREADY_RAISED']);
        expect(await refusal(raise(ann(), ofItems(list, ['K-9'])))).toEqual([404, null]);
        const trail = await prisma.auditLog.findMany({ where: { tenantId: A, action: 'INVENTORY_FOLLOW_UP_RAISED' } });
        expect(JSON.stringify(trail)).not.toMatch(/K-[123]/);

        await deleteAuditDataset(ann(), list);
        const back = await listInventoryFollowUps(ann(), { findingId: raised.findingId! });
        expect(back.followUps.map(({ itemCode, datasetId }) => [itemCode, datasetId]).sort()).toEqual([['K-1', list], ['K-2', list]]);
        expect(back.sources).toEqual([{ kind: 'LIST', id: list, number: null, procedure: null, label: 'Stock', deleted: true, auditId: at[A]!.audit }]);
    });
});

describe('from the accounts', () => {
    const LIST: StockLine[] = [{ itemCode: 'K-1', quantity: '10', unitCost: '10', itemName: 'Kettle', unit: 'pcs' }];
    const record = (datasetId: string, balance: string) =>
        recordLedgerBalance(ann(), RecordLedgerBalanceSchema.parse({ auditId: at[A]!.audit, datasetIds: [datasetId], balance, accounts: '302', readFrom: 'Trial balance', commandKey: randomUUID() }));
    const ofBalance = (balanceId: string, more: object = {}) => ({ source: 'LEDGER', balanceId, title: 'The stock list does not agree with the accounts', ...more });

    it('raises a balance that does not agree, refuses one that does, and takes a later record as a new matter', async () => {
        const list = await stockList(LIST);
        expect(await refusal(raise(ann(), ofBalance((await record(list, '100')).id)))).toEqual([409, 'NOT_AN_EXCEPTION']);
        const off = await record(list, '120');
        const raised = await raise(ann(), ofBalance(off.id));
        expect(raised).toMatchObject({ kind: 'FINDING', raised: 1 });
        expect(await refusal(raise(ann(), ofBalance(off.id)))).toEqual([409, 'ALREADY_RAISED']);
        expect((await raise(ann(), ofBalance((await record(list, '130')).id))).raised).toBe(1);
        expect((await listInventoryFollowUps(ann(), { findingId: raised.findingId! })).sources).toMatchObject([{ kind: 'BALANCE', id: off.id, number: 2 }]);
    });
});

describe('from a cut-off test', () => {
    const MOVES = [
        { itemCode: 'A', onDate: '2026-01-02', flow: 'IN', quantity: '5', amount: '500', docNo: 'R-101' },
        { itemCode: 'C', onDate: '2025-12-30', flow: 'OUT', quantity: '-1', amount: '-100', docNo: 'S-203' },
    ];
    const make = async () =>
        makeCutoffTest(ann(), MakeCutoffTestSchema.parse({ auditId: at[A]!.audit, datasetId: await dataset('STOCK_MOVEMENTS', MOVES, { label: 'Moves', from: '2025-11-01', day: '2026-01-31' }), periodEndOn: DAY, commandKey: randomUUID() }));
    const check = (testId: string, docNo: string, flow: 'IN' | 'OUT', bookedOn: string, movedOn: string, after = 0) =>
        recordCutoffCheck(ann(), testId, RecordCutoffCheckSchema.parse({ docNo, flow, bookedOn, movedOn, notProduced: false, after, commandKey: randomUUID() }));
    const ofDocuments = (testId: string, documents: object[], more: object = {}) => ({ source: 'CUTOFF', testId, documents, title: 'Stock movements booked on the wrong side of the period end (1 document)', ...more });
    const R101 = { docNo: 'R-101', flow: 'IN', bookedOn: '2026-01-02' };

    it('raises a document whose last check is an error, holds it through a later check, and refuses one on the right side', async () => {
        const test = await make();
        await check(test.id, 'R-101', 'IN', '2026-01-02', '2025-12-30');
        await check(test.id, 'S-203', 'OUT', '2025-12-30', '2025-12-30');
        expect(await refusal(raise(ann(), ofDocuments(test.id, [{ docNo: 'S-203', flow: 'OUT', bookedOn: '2025-12-30' }])))).toEqual([409, 'NOT_AN_EXCEPTION']);
        expect(await refusal(raise(ann(), ofDocuments(test.id, [{ docNo: 'R-999', flow: 'IN', bookedOn: '2026-01-02' }])))).toEqual([404, null]);
        const raised = await raise(ann(), ofDocuments(test.id, [R101]));
        expect(raised.raised).toBe(1);
        // Read again later, still on the wrong side: the same document, held by the first.
        await check(test.id, 'R-101', 'IN', '2026-01-02', '2025-12-29', 1);
        expect(await refusal(raise(ann(), ofDocuments(test.id, [R101])))).toEqual([409, 'ALREADY_RAISED']);
        const listed = await listInventoryFollowUps(ann(), { auditId: at[A]!.audit });
        expect(listed.followUps).toMatchObject([{ source: 'CUTOFF', testId: test.id, docNo: 'R-101', flow: 'IN', bookedOn: '2026-01-02', live: true }]);
        expect(listed.sources).toMatchObject([{ kind: 'CUTOFF', id: test.id, number: 1 }]);
        expect(JSON.stringify(await prisma.auditLog.findMany({ where: { tenantId: A, action: 'INVENTORY_FOLLOW_UP_RAISED' } }))).not.toMatch(/R-101/);
    });

    it('refuses a test set aside', async () => {
        const test = await make();
        await check(test.id, 'R-101', 'IN', '2026-01-02', '2025-12-30');
        await setCutoffTestAside(ann(), test.id, { setAside: { code: 'WRONG_DATA', note: null } });
        expect(await refusal(raise(ann(), ofDocuments(test.id, [R101])))).toEqual([409, 'CUTOFF_SET_ASIDE']);
    });
});

