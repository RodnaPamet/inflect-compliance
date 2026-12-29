/**
 * The summaries of imported client data (Infleqt Audit 6d), against a real
 * database. The expected figures were worked out by hand from the lines beside
 * them, not by the code they are for.
 *
 *   - every figure, for each kind, by item, by item and month, by group and month;
 *   - a figure is NULL where nothing was added, and its count says when a line is missing;
 *   - READY only when they add up to the dataset; over the limit PARTIAL; a
 *     dataset deleted meanwhile keeps none; three tries;
 *   - a completed audit's lines are removed by a partner or a manager, and the
 *     summaries stay and read the same.
 */
import { randomUUID } from 'crypto';
import { Role, type Prisma, type PrismaClient } from '@prisma/client';

const enqueue = jest.fn(async (..._args: unknown[]) => ({ id: 'j' }));
jest.mock('@/app-layer/jobs/queue', () => ({ enqueue: (...args: unknown[]) => enqueue(...args) }));
jest.mock('@/lib/audit-datasets/quiet-hours', () => jest.requireActual('../helpers/dataset-work').hours);
jest.mock('@/app-layer/services/upload-disk-room', () => jest.requireActual('../helpers/dataset-work').disk);

import { prismaTestClient } from '../helpers/db';
import { machine, resetMachine } from '../helpers/dataset-work';
import { makeRequestContext } from '../helpers/make-context';
import { deleteAuditRowsForTenants } from '../helpers/audit-cleanup';
import { hashForLookup } from '@/lib/security/encryption';
import { runInTenantContext, type PrismaTx } from '@/lib/db-context';
import { DATASET_KIND_SPECS, type DatasetKind } from '@/lib/audit-datasets/kinds';
import { closingAt, hasSeveralUnits, unitValueIn, type ItemMonths } from '@/lib/audit-datasets/summary-reading';
import { AuditDatasetRepository, type CanonicalLine } from '@/app-layer/repositories/AuditDatasetRepository';
import { AuditDatasetSummaryRepository } from '@/app-layer/repositories/AuditDatasetSummaryRepository';
import { loadDataset } from '@/app-layer/services/audit-dataset-loader';
import { summariseDataset, type SummaryOutcome } from '@/app-layer/services/audit-dataset-summary';
import { sweepDatasets } from '@/app-layer/services/audit-dataset-sweep';
import { deleteAuditDataset, getAuditDataset, listAuditDatasetLines, removeAuditDatasetLines } from '@/app-layer/usecases/audit-datasets';
import { summariseAuditDatasetAgain } from '@/app-layer/usecases/audit-dataset-summaries';
import type { RequestContext } from '@/app-layer/types';

const prisma: PrismaClient = prismaTestClient();
jest.setTimeout(120_000);

const RUN = `dsum${randomUUID().slice(0, 8)}`;
const [A, B, COMPLIANCE] = [`${RUN}-a`, `${RUN}-b`, `${RUN}-c`];
const TENANTS = [A, B, COMPLIANCE];
const [FIRM, COMPANY] = [`${RUN}-firm`, `${RUN}-company`];
const EMAIL = `person@${RUN}.test`;
let person = '';
const place: Record<string, { audit: string; request: string; item: string }> = {};

const ctxOf = (tenantId: string, role: Role = Role.ADMIN, overrides: Partial<RequestContext> = {}) =>
    makeRequestContext(role, { tenantId, tenantSlug: tenantId, userId: person, ...overrides });
const as = <T>(tenantId: string, work: (db: PrismaTx) => Promise<T>) => runInTenantContext(ctxOf(tenantId), work);

async function clearDatasets() {
    await prisma.auditDataset.deleteMany({ where: { tenantId: { in: TENANTS } } });
}
async function clear() {
    await clearDatasets();
    for (const tenantId of TENANTS) {
        await prisma.audit.deleteMany({ where: { tenantId } });
        await prisma.fileRecord.deleteMany({ where: { tenantId } });
    }
    await prisma.notification.deleteMany({ where: { tenantId: { in: TENANTS } } });
    await deleteAuditRowsForTenants(prisma, TENANTS);
    await prisma.tenant.deleteMany({ where: { id: { in: TENANTS } } });
    await prisma.organization.deleteMany({ where: { id: { in: [FIRM, COMPANY] } } });
    await prisma.user.deleteMany({ where: { emailHash: hashForLookup(EMAIL) } });
}

beforeAll(async () => {
    await clear();
    person = (await prisma.user.create({ data: { email: EMAIL, emailHash: hashForLookup(EMAIL), name: 'The Manager' } })).id;
    await prisma.organization.create({ data: { id: FIRM, name: FIRM, slug: FIRM, productEdition: 'AUDIT' } });
    await prisma.organization.create({ data: { id: COMPANY, name: COMPANY, slug: COMPANY } });
    for (const tenantId of TENANTS) {
        await prisma.tenant.create({ data: { id: tenantId, name: tenantId, slug: tenantId, organizationId: tenantId === COMPLIANCE ? COMPANY : FIRM } });
        const audit = await prisma.audit.create({ data: { tenantId, title: 'FY2025', status: 'IN_PROGRESS' } });
        const request = await prisma.auditEvidenceRequest.create({ data: { tenantId, auditId: audit.id, number: 1, title: 'Stock', status: 'OPEN', openedAt: new Date(), openedByUserId: person, createdByUserId: person } });
        const file = await prisma.fileRecord.create({
            data: { tenantId, pathKey: `tenants/${tenantId}/${randomUUID()}`, originalName: 'x.csv', mimeType: 'text/csv', sizeBytes: 10, sha256: 'a'.repeat(64), status: 'STORED', uploadedByUserId: person },
        });
        const item = await prisma.auditEvidenceRequestClientItem.create({ data: { tenantId, requestId: request.id, kind: 'FILE', fileRecordId: file.id, title: 'x.csv', addedByUserId: person } });
        place[tenantId] = { audit: audit.id, request: request.id, item: item.id };
    }
});
afterEach(async () => {
    jest.restoreAllMocks();
    resetMachine();
    enqueue.mockClear();
    await clearDatasets();
    await prisma.audit.updateMany({ where: { tenantId: { in: TENANTS } }, data: { status: 'IN_PROGRESS' } });
});
afterAll(async () => {
    await clear();
    await prisma.$disconnect();
});

type Cells = Record<string, string | null>;

/** Seal these lines as a dataset. Line 1 of the file is its headers. */
async function sealed(kind: DatasetKind, lines: Cells[], tenantId = A): Promise<string> {
    const { id, outcome } = await loaded(kind, lines, tenantId);
    expect(outcome).toEqual({ status: 'COMPLETE' });
    return id;
}
async function queuedAgain(lines: Cells[]): Promise<string> {
    const { id, outcome } = await loaded('STOCK_MOVEMENTS', lines, A);
    expect(outcome).toEqual({ status: 'REFUSED', code: 'SAME_AS_EXISTING' });
    return id;
}
async function loaded(kind: DatasetKind, lines: Cells[], tenantId: string) {
    const present = DATASET_KIND_SPECS[kind].columns.filter((column) => lines.some((cells) => cells[column] !== undefined));
    const oneDay = kind === 'STOCK_LIST' || kind === 'PRICE_LIST';
    const money = present.some((column) => ['unitCost', 'unitPrice', 'amount', 'costAmount'].includes(column));
    const data: Prisma.AuditDatasetUncheckedCreateInput = {
        tenantId,
        auditId: place[tenantId]!.audit,
        requestId: place[tenantId]!.request,
        sourceItemId: place[tenantId]!.item,
        datasetKind: kind,
        label: 'Client data',
        sourceFileName: 'x.csv',
        sourceFileBytes: 10,
        sourceFileSha256: randomUUID().replace(/-/g, '').repeat(2),
        sourceFileKind: 'csv',
        readingJson: {},
        mappingJson: {},
        presentColumns: present,
        currency: money ? 'EUR' : null,
        vatBasis: kind === 'SALES_LINES' || kind === 'PRICE_LIST' ? 'EXCLUDED' : null,
        periodStart: oneDay ? null : new Date('2025-01-01'),
        periodEnd: new Date('2026-01-31'),
        createdByUserId: person,
    };
    const { id } = await prisma.auditDataset.create({ data });
    const holder = randomUUID();
    await as(tenantId, (db) => AuditDatasetRepository.takeLease(db, { tenantId }, id, holder));
    const canonical: CanonicalLine[] = lines.map((cells, n) => ({ lineNo: n + 2, values: DATASET_KIND_SPECS[kind].columns.map((column) => cells[column] ?? null) }));
    const source = {
        async *lines() {
            yield* canonical;
        },
        seen: () => ({ leftOutAbove: 0, leftOutBelow: 0, leftOutOfPeriod: 0, roundedCells: {} }),
    };
    const outcome = await loadDataset(ctxOf(tenantId), id, holder, source);
    await prisma.auditDataset.updateMany({ where: { id, leaseHolder: { not: null } }, data: { leaseHolder: null, leaseExpiresAt: null } });
    return { id, outcome };
}

const summarise = (datasetId: string, tenantId = A): Promise<SummaryOutcome> => summariseDataset({ tenantId, datasetId });
async function summarised(kind: DatasetKind, lines: Cells[]): Promise<string> {
    const id = await sealed(kind, lines);
    expect(await summarise(id)).toEqual({ status: 'READY' });
    return id;
}
const stored = (id: string) => prisma.auditDataset.findUniqueOrThrow({ where: { id } });

/** A row as a person would write it down: days, plain numbers, and nothing that is NULL. */
function plain(row: object | null): Record<string, string | number> {
    const { tenantId: _t, datasetId: _d, ...rest } = row as Record<string, unknown>;
    return Object.fromEntries(
        Object.entries(rest).flatMap(([name, value]) => {
            if (value === null) return [];
            if (value instanceof Date) return [[name, value.toISOString().slice(0, 10)]];
            return [[name, typeof value === 'object' ? Number(String(value)) : (value as string | number)]];
        }),
    );
}
const item = async (datasetId: string, itemCode: string) => plain(await prisma.auditDatasetItem.findUniqueOrThrow({ where: { tenantId_datasetId_itemCode: { tenantId: A, datasetId, itemCode } } }));
const itemMonths = async (datasetId: string, itemCode: string) => (await prisma.auditDatasetItemMonth.findMany({ where: { datasetId, itemCode }, orderBy: { monthOn: 'asc' } })).map(plain);
const groupMonths = async (datasetId: string) => (await prisma.auditDatasetGroupMonth.findMany({ where: { datasetId }, orderBy: [{ productGroup: 'asc' }, { monthOn: 'asc' }] })).map(plain);
const readMonths = (datasetId: string, itemCode: string) => as(A, (db) => AuditDatasetSummaryRepository.itemMonths(db, { tenantId: A }, datasetId, [itemCode]));
/** As the later work reads them. */
async function monthsOf(datasetId: string, itemCode: string): Promise<ItemMonths> {
    const read = await readMonths(datasetId, itemCode);
    if (!read.available) throw new Error(read.why);
    return read.items.get(itemCode)!;
}
async function summaryRows(datasetId: string): Promise<[number, number, number]> {
    const where = { datasetId };
    return [await prisma.auditDatasetItem.count({ where }), await prisma.auditDatasetItemMonth.count({ where }), await prisma.auditDatasetGroupMonth.count({ where })];
}

const ONE_NAME = { nameVariants: 0, groupVariants: 0, unitVariants: 0 };

/** Opening 100; in 50, of which 5 went back; out 30 and 20, the second with no cost; 10 moved inside; 7 in after the year's end. */
const ROLL_FORWARD: Cells[] = [
    { itemCode: 'R', productGroup: 'Bolts', onDate: '2025-01-01', flow: 'OPENING', quantity: '100', unitCost: '2', amount: null },
    { itemCode: 'R', productGroup: 'Bolts', onDate: '2025-02-10', flow: 'IN', quantity: '50', unitCost: '2.2', amount: null },
    { itemCode: 'R', productGroup: 'Bolts', onDate: '2025-03-05', flow: 'IN', quantity: '-5', unitCost: '2.2', amount: null },
    { itemCode: 'R', productGroup: 'Bolts', onDate: '2025-06-30', flow: 'OUT', quantity: '-30', unitCost: '2', amount: null },
    { itemCode: 'R', productGroup: 'Bolts', onDate: '2025-09-15', flow: 'TRANSFER', quantity: '10', unitCost: '2', amount: null },
    { itemCode: 'R', productGroup: 'Bolts', onDate: '2025-11-30', flow: 'OUT', quantity: '-20', unitCost: null, amount: null },
    { itemCode: 'R', productGroup: 'Bolts', onDate: '2026-01-10', flow: 'IN', quantity: '7', unitCost: null, amount: '17.5' },
    // Nothing but a corrected cost: it moves nothing.
    { itemCode: 'R', productGroup: 'Bolts', onDate: '2025-12-20', flow: 'IN', quantity: '0', unitCost: null, amount: '3' },
];

describe('every figure, worked out by hand', () => {
    it('of a stock list', async () => {
        const id = await summarised('STOCK_LIST', [
            { itemCode: 'K', itemName: 'Kettle', productGroup: 'Kitchen', quantity: '5', unit: 'pcs', unitCost: '2', lastMovementOn: '2025-04-01' },
            { itemCode: 'K', itemName: 'Kettle', productGroup: 'Kitchen', quantity: '5', unit: 'pcs', unitCost: '3', lastMovementOn: null },
        ]);
        expect(await item(id, 'K')).toEqual({
            itemCode: 'K', itemName: 'Kettle', productGroup: 'Kitchen', unit: 'pcs', nameVariants: 1, groupVariants: 1, unitVariants: 1,
            rowCount: 2, quantity: 10, quantityRows: 2, value: 25, valueRows: 2, lastMovementOn: '2025-04-01', lastMovementRows: 1, unitValueLow: 2, unitValueHigh: 3,
        });
        // It is as at one day: there is nothing to say by month.
        expect(await summaryRows(id)).toEqual([1, 0, 0]);
    });

    it('of stock movements, where opening balances and transfers are never in or out', async () => {
        const id = await summarised('STOCK_MOVEMENTS', ROLL_FORWARD);
        expect(await item(id, 'R')).toEqual({
            itemCode: 'R', productGroup: 'Bolts', ...ONE_NAME, groupVariants: 1,
            // Six lines in or out: 50 - 5 - 30 - 20 + 7 + 0, and 110 - 11 - 60 + 17.5 + 3 with one cost missing.
            rowCount: 6, quantity: 2, quantityRows: 6, value: 59.5, valueRows: 5,
            quantityIn: 52, quantityOut: 50, valueIn: 119.5, valueOut: 60,
            openingRows: 1, openingQuantity: 100, openingValue: 200, openingValueRows: 1,
            transferRows: 1, transferQuantity: 10, transferValue: 20, transferValueRows: 1,
            firstOn: '2025-02-10', lastOn: '2026-01-10', lastInOn: '2026-01-10', lastOutOn: '2025-11-30',
            latestUnitValue: 2.5, latestUnitValueOn: '2026-01-10', unitValueLow: 2.2, unitValueHigh: 2.5,
        });
        const months = await itemMonths(id, 'R');
        expect(months.map((m) => m.monthOn)).toEqual(['2025-01-01', '2025-02-01', '2025-03-01', '2025-06-01', '2025-09-01', '2025-11-01', '2025-12-01', '2026-01-01']);
        // The month a receipt was reversed in: nothing arrived in it.
        expect(months[2]).toEqual({
            itemCode: 'R', monthOn: '2025-03-01', rowCount: 1, quantity: -5, quantityRows: 1, value: -11, valueRows: 1, quantityIn: -5, valueIn: -11,
            openingRows: 0, openingValueRows: 0, transferRows: 0, transferValueRows: 0, firstOn: '2025-03-05', lastOn: '2025-03-05',
        });
        // The month of a transfer: no line in or out, and no last movement.
        expect(months[4]).toEqual({ itemCode: 'R', monthOn: '2025-09-01', rowCount: 0, quantityRows: 0, valueRows: 0, openingRows: 0, openingValueRows: 0, transferRows: 1, transferQuantity: 10, transferValue: 20, transferValueRows: 1 });

        // Closing at 31 December: 100 + 45 - 50.
        const read = [await monthsOf(id, 'R')];
        expect(read[0]!.dataset).toEqual({ kind: 'STOCK_MOVEMENTS', periodStart: '2025-01-01', periodEnd: '2026-01-31', firstOn: '2025-01-01', lastOn: '2026-01-10', currency: 'EUR', vatBasis: null, opens: true });
        expect(closingAt(read, '2025-12')).toEqual({
            why: null,
            found: {
                quantity: { value: '95', whole: true },
                // 200 + 110 - 11 + 3 - 60, and one line went out at no cost.
                value: { value: '242', whole: false },
                lastMovementOn: '2025-11-30',
                fromOpening: true,
                dataEndsOn: '2026-01-10',
            },
        });
        expect(closingAt(read, '2026-01')).toMatchObject({ found: { quantity: { value: '102' }, lastMovementOn: '2026-01-10' } });
        expect(closingAt(read, '2026-02')).toEqual({ why: 'PERIOD_NOT_COVERED' });
        expect(unitValueIn(read, '2025-12')).toEqual({ why: null, found: { value: '2.2', on: '2025-02-10', ofAnEarlierMonth: true } });
        expect(unitValueIn(read, '2026-01')).toEqual({ why: null, found: { value: '2.5', on: '2026-01-10', ofAnEarlierMonth: false } });
    });

    it('of transfers, one of them without a cost: what they come to is then not whole', async () => {
        const id = await summarised('STOCK_MOVEMENTS', [
            { itemCode: 'T', onDate: '2025-02-01', flow: 'TRANSFER', quantity: '-10', unitCost: null },
            { itemCode: 'T', onDate: '2025-02-01', flow: 'TRANSFER', quantity: '10', unitCost: '2' },
        ]);
        for (const read of [await item(id, 'T'), (await itemMonths(id, 'T'))[0]]) expect(read).toMatchObject({ transferRows: 2, transferQuantity: 0, transferValue: 20, transferValueRows: 1 });
        expect((await groupMonths(id))[0]).toMatchObject({ transferRows: 2, transferValue: 20, transferValueRows: 1 });
    });

    it('of two files, the second of which starts from what the first left', async () => {
        const line = (onDate: string, flow: string, quantity: string) => ({ itemCode: 'R', onDate, flow, quantity, unitCost: '2', unit: 'бр' });
        const first = await summarised('STOCK_MOVEMENTS', [line('2025-01-01', 'OPENING', '100'), line('2025-03-01', 'IN', '50'), line('2025-06-10', 'OUT', '-30')]);
        const second = await summarised('STOCK_MOVEMENTS', [line('2025-07-01', 'OPENING', '120'), { ...line('2025-07-02', 'IN', '5'), unit: 'Бр.' }]);
        const [a, b] = [await monthsOf(first, 'R'), await monthsOf(second, 'R')];
        expect([a.unitKey, b.unitKey, hasSeveralUnits([a, b])]).toEqual(['бр', 'бр', false]);
        // 245 would count the 120 twice.
        expect(closingAt([a, b], '2025-12')).toEqual({ why: 'DATASET_OPENS_AGAIN' });
        expect(closingAt([b], '2025-12')).toMatchObject({ why: null, found: { quantity: { value: '125', whole: true }, value: { value: '250', whole: true } } });
        // An item the data has no line of, in data that was added up.
        expect((await monthsOf(second, 'NONE')).months).toEqual([]);
        expect(closingAt([await monthsOf(second, 'NONE')], '2025-12')).toEqual({ why: null, found: null });
    });

    it('of sales', async () => {
        const id = await summarised('SALES_LINES', [
            { itemCode: 'S', productGroup: 'Tea', onDate: '2025-03-10', quantity: '4', unitPrice: '2.5', unitCost: '1.5', amount: null, costAmount: null },
            { itemCode: 'S', productGroup: 'Tea', onDate: '2025-03-20', quantity: '10', unitPrice: null, unitCost: null, amount: '24', costAmount: '15' },
            { itemCode: 'S', productGroup: 'Tea', onDate: '2025-03-25', quantity: '-2', unitPrice: '2.4', unitCost: null, amount: null, costAmount: null },
            { itemCode: 'S', productGroup: 'Tea', onDate: '2025-05-01', quantity: '3', unitPrice: null, unitCost: '2', amount: '9', costAmount: null },
            { itemCode: 'T', productGroup: null, onDate: '2025-05-02', quantity: '1', unitPrice: '100', unitCost: '60', amount: null, costAmount: null },
        ]);
        expect(await item(id, 'S')).toEqual({
            itemCode: 'S', productGroup: 'Tea', ...ONE_NAME, groupVariants: 1, rowCount: 4, quantity: 15, quantityRows: 4,
            // 10 + 24 - 4.8 + 9; and 6 + 15 + 6, the return without a cost.
            value: 38.2, valueRows: 4, costValue: 27, costRows: 3,
            firstOn: '2025-03-10', lastOn: '2025-05-01', lastOutOn: '2025-05-01', latestUnitValue: 3, latestUnitValueOn: '2025-05-01', unitValueLow: 2.4, unitValueHigh: 3,
        });
        expect((await itemMonths(id, 'S'))[0]).toEqual({
            itemCode: 'S', monthOn: '2025-03-01', rowCount: 3, quantity: 12, quantityRows: 3, value: 29.2, valueRows: 3, costValue: 21, costRows: 2,
            // A return is a line of its month, and nothing that left.
            firstOn: '2025-03-10', lastOn: '2025-03-25', lastOutOn: '2025-03-20', latestUnitValue: 2.4, latestUnitValueOn: '2025-03-20',
        });
        // By group: no quantity, and lines with no group under a group with no name.
        expect(await groupMonths(id)).toEqual([
            { productGroup: '', monthOn: '2025-05-01', rowCount: 1, value: 100, valueRows: 1, costValue: 60, costRows: 1 },
            { productGroup: 'Tea', monthOn: '2025-03-01', rowCount: 3, value: 29.2, valueRows: 3, costValue: 21, costRows: 2 },
            { productGroup: 'Tea', monthOn: '2025-05-01', rowCount: 1, value: 9, valueRows: 1, costValue: 6, costRows: 1 },
        ]);
    });

    it('of purchase costs, where the lower of two lines on one day is the latest', async () => {
        const id = await summarised('PURCHASE_COSTS', [
            { itemCode: 'P', onDate: '2025-02-01', quantity: '10', unitCost: '5', amount: null },
            { itemCode: 'P', onDate: '2025-02-01', quantity: '2', unitCost: null, amount: '11' },
            { itemCode: 'P', onDate: '2025-04-01', quantity: null, unitCost: '6', amount: null },
            { itemCode: 'P', onDate: '2025-05-01', quantity: '-1', unitCost: '6.5', amount: null },
        ]);
        expect(await item(id, 'P')).toEqual({
            itemCode: 'P', ...ONE_NAME, rowCount: 4, quantity: 11, quantityRows: 3, value: 54.5, valueRows: 3,
            firstOn: '2025-02-01', lastOn: '2025-05-01', lastInOn: '2025-04-01', latestUnitValue: 6, latestUnitValueOn: '2025-04-01', unitValueLow: 5, unitValueHigh: 6,
        });
        const [february, , may] = await itemMonths(id, 'P');
        expect(february).toMatchObject({ latestUnitValue: 5.5, latestUnitValueOn: '2025-02-01' });
        // A credit note is no purchase and prices nothing.
        expect(may).toEqual({ itemCode: 'P', monthOn: '2025-05-01', rowCount: 1, quantity: -1, quantityRows: 1, value: -6.5, valueRows: 1, firstOn: '2025-05-01', lastOn: '2025-05-01' });
    });

    it('of a price list, where a price with no day is the oldest', async () => {
        const id = await summarised('PRICE_LIST', [
            { itemCode: 'L', validFrom: '2025-06-01', unitPrice: '12' },
            { itemCode: 'L', validFrom: '2025-06-01', unitPrice: '11' },
            { itemCode: 'L', validFrom: '2025-01-01', unitPrice: '10' },
            { itemCode: 'L', validFrom: null, unitPrice: '9' },
            { itemCode: 'M', validFrom: null, unitPrice: '7' },
        ]);
        expect(await item(id, 'L')).toEqual({ itemCode: 'L', ...ONE_NAME, rowCount: 4, latestUnitValue: 11, latestUnitValueOn: '2025-06-01', unitValueLow: 9, unitValueHigh: 12 });
        expect(await item(id, 'M')).toEqual({ itemCode: 'M', ...ONE_NAME, rowCount: 1, latestUnitValue: 7, unitValueLow: 7, unitValueHigh: 7 });
        expect(await summaryRows(id)).toEqual([2, 0, 0]);
    });
});

describe('from what the client gave to a margin', () => {
    const DAY = { itemCode: 'S', onDate: '2025-03-10', quantity: '4' };
    // Four sold for 10.00, bought for 6.00: 4.00, whichever way it is written.
    it.each<[string, Cells]>([
        ['price and unit cost', { unitPrice: '2.5', unitCost: '1.5' }],
        ['amount and unit cost', { amount: '10', unitCost: '1.5' }],
        ['price and amount of cost', { unitPrice: '2.5', costAmount: '6' }],
        ['both amounts', { amount: '10', costAmount: '6' }],
        ['everything', { unitPrice: '2.5', amount: '10', unitCost: '1.5', costAmount: '6' }],
    ])('sales with %s', async (_name, cells) => {
        const id = await summarised('SALES_LINES', [{ ...DAY, ...cells }]);
        const [group] = await groupMonths(id);
        for (const read of [await item(id, 'S'), (await itemMonths(id, 'S'))[0]!, group!]) {
            expect(read).toMatchObject({ value: 10, costValue: 6, valueRows: 1, costRows: 1 });
            expect(Number(read.value) - Number(read.costValue)).toBe(4);
        }
        expect(await item(id, 'S')).toMatchObject({ latestUnitValue: 2.5 });
    });

    it.each<[string, DatasetKind, Cells]>([
        ['purchases with a unit cost only', 'PURCHASE_COSTS', { onDate: '2025-03-01', unitCost: '1.5' }],
        ['purchases with an amount', 'PURCHASE_COSTS', { onDate: '2025-03-01', quantity: '8', amount: '12' }],
        ['movements with an amount', 'STOCK_MOVEMENTS', { onDate: '2025-03-01', flow: 'IN', quantity: '8', amount: '12' }],
        ['movements with a unit cost', 'STOCK_MOVEMENTS', { onDate: '2025-03-01', flow: 'IN', quantity: '8', unitCost: '1.5' }],
        ['a price list', 'PRICE_LIST', { unitPrice: '1.5' }],
    ])('one piece costs 1.50: %s', async (_name, kind, cells) => {
        expect(await item(await summarised(kind, [{ itemCode: 'S', ...cells }]), 'S')).toMatchObject({ latestUnitValue: 1.5, unitValueLow: 1.5, unitValueHigh: 1.5 });
    });

    it('a stock list with amounts has a cost for one piece', async () => {
        expect(await item(await summarised('STOCK_LIST', [{ itemCode: 'S', quantity: '8', amount: '12' }]), 'S')).toMatchObject({ value: 12, unitValueLow: 1.5, unitValueHigh: 1.5 });
    });

    it('one blank cost leaves the count one short everywhere, and a column that is not there leaves no sum', async () => {
        const id = await summarised('SALES_LINES', [
            { ...DAY, productGroup: 'Tea', unitPrice: '2.5', unitCost: '1.5' },
            { ...DAY, productGroup: 'Tea', unitPrice: '2.5', unitCost: null },
            { ...DAY, productGroup: 'Tea', unitPrice: '2.5', unitCost: '1.5' },
        ]);
        for (const read of [await item(id, 'S'), (await itemMonths(id, 'S'))[0], (await groupMonths(id))[0]]) expect(read).toMatchObject({ rowCount: 3, valueRows: 3, costRows: 2, costValue: 12 });

        const without = await summarised('SALES_LINES', [{ ...DAY, itemCode: 'S2', unitPrice: '2.5' }]);
        const none = await prisma.auditDatasetItem.findFirstOrThrow({ where: { datasetId: without } });
        // Not zero: nobody said what it cost.
        expect([none.costValue, none.costRows]).toEqual([null, 0]);
        // And what sales never have is not counted at all.
        expect([none.quantityIn, none.openingRows, none.lastMovementRows]).toEqual([null, null, null]);
    });
});

describe('names, groups and units', () => {
    it('names an item in two units; a unit written another way is the same one', async () => {
        const id = await summarised('STOCK_LIST', [
            { itemCode: 'ONE', quantity: '1', unit: 'бр', itemName: 'Винт', productGroup: 'Метал' },
            { itemCode: 'ONE', quantity: '1', unit: 'Бр.', itemName: 'Винт', productGroup: 'Метал' },
            { itemCode: 'ONE', quantity: '1', unit: 'б р .', itemName: 'Винт М6', productGroup: 'Крепежи' },
            { itemCode: 'TWO', quantity: '10', unit: 'бр', itemName: 'Болт', productGroup: null },
            { itemCode: 'TWO', quantity: '1', unit: 'кутия', itemName: null, productGroup: null },
        ]);
        expect(await item(id, 'ONE')).toMatchObject({ unitVariants: 1, nameVariants: 2, groupVariants: 2, itemName: 'Винт', productGroup: 'Крепежи' });
        expect(await item(id, 'TWO')).toMatchObject({ unitVariants: 2, nameVariants: 1, groupVariants: 0, itemName: 'Болт' });
    });
});

describe('a summary is whole, or there is none', () => {
    const EXTRA = {
        AuditDatasetItem: `INSERT INTO "AuditDatasetItem" ("tenantId", "datasetId", "itemCode", "rowCount", "quantity", "nameVariants", "groupVariants", "unitVariants") VALUES ($1, $2, 'EXTRA', 0, 0.000001, 0, 0, 0)`,
        AuditDatasetItemMonth: `INSERT INTO "AuditDatasetItemMonth" ("tenantId", "datasetId", "itemCode", "monthOn", "rowCount", "quantity") VALUES ($1, $2, 'EXTRA', '2025-01-01', 0, 0.000001)`,
        AuditDatasetGroupMonth: `INSERT INTO "AuditDatasetGroupMonth" ("tenantId", "datasetId", "productGroup", "monthOn", "rowCount") VALUES ($1, $2, 'EXTRA', '2025-01-01', 1)`,
    };
    it.each(Object.entries(EXTRA))('is not READY when %s does not add up, and nothing of it stays', async (_table, extra) => {
        const id = await sealed('STOCK_MOVEMENTS', ROLL_FORWARD);
        const real = AuditDatasetSummaryRepository.addItems.bind(AuditDatasetSummaryRepository);
        jest.spyOn(AuditDatasetSummaryRepository, 'addItems').mockImplementation(async (db, ctx, dataset, from) => {
            await real(db, ctx, dataset, from);
            await db.$executeRawUnsafe(extra, A, id);
        });
        expect(await summarise(id)).toEqual({ status: 'FAILED', code: 'DOES_NOT_ADD_UP' });
        expect(await summaryRows(id)).toEqual([0, 0, 0]);
        expect(await stored(id)).toMatchObject({ status: 'COMPLETE', summaryStatus: 'FAILED', summaryFailure: 'DOES_NOT_ADD_UP', summaryTries: 1, leaseHolder: null, summarisedAt: null });
    });

    it.each(['addItemMonths', 'addGroupMonths'] as const)('compares what %s wrote too', async (step) => {
        const id = await sealed('STOCK_MOVEMENTS', ROLL_FORWARD);
        const real = AuditDatasetSummaryRepository[step].bind(AuditDatasetSummaryRepository) as (...args: unknown[]) => Promise<never>;
        // Half of the lines are not looked at.
        jest.spyOn(AuditDatasetSummaryRepository, step).mockImplementation(async (...args: unknown[]) => {
            const db = args[0] as PrismaTx;
            const through = new Proxy(db, {
                get: (target, name) =>
                    name === '$executeRaw'
                        ? (strings: TemplateStringsArray, ...values: unknown[]) => target.$executeRaw(Object.assign(strings.map((s) => s.replace('GROUP BY 1, 2', 'AND "lineNo" > 4 GROUP BY 1, 2')), { raw: strings.raw }) as never, ...(values as never[]))
                        : Reflect.get(target, name),
            });
            return real(through, ...args.slice(1));
        });
        expect(await summarise(id)).toEqual({ status: 'FAILED', code: 'DOES_NOT_ADD_UP' });
        expect(await summaryRows(id)).toEqual([0, 0, 0]);
    });

    it('is PARTIAL over the limit: the items and the groups are there, and the same as otherwise', async () => {
        const whole = await summarised('STOCK_MOVEMENTS', ROLL_FORWARD);
        const [figures, groups] = [await item(whole, 'R'), await groupMonths(whole)];
        await clearDatasets();
        const id = await sealed('STOCK_MOVEMENTS', ROLL_FORWARD);
        const real = AuditDatasetSummaryRepository.addItemMonths.bind(AuditDatasetSummaryRepository);
        jest.spyOn(AuditDatasetSummaryRepository, 'addItemMonths').mockImplementation((db, ctx, dataset) => real(db, ctx, dataset, 7));
        expect(await summarise(id)).toEqual({ status: 'PARTIAL' });
        expect(await stored(id)).toMatchObject({ summaryStatus: 'PARTIAL', summaryFailure: 'TOO_MANY_ITEM_MONTHS', leaseHolder: null });
        expect(await summaryRows(id)).toEqual([1, 0, 8]);
        expect(await item(id, 'R')).toEqual(figures);
        expect(await groupMonths(id)).toEqual(groups);
        // Months that are not there are not months without a movement.
        expect(await readMonths(id, 'R')).toEqual({ available: false, why: 'TOO_MANY_ITEM_MONTHS' });
    });

    it('has no months to read until it is READY, nor of a list, and says which', async () => {
        const id = await sealed('STOCK_MOVEMENTS', ROLL_FORWARD);
        expect(await readMonths(id, 'R')).toEqual({ available: false, why: 'DATASET_NOT_SUMMARISED' });
        await summarise(id);
        expect(await readMonths(id, 'R')).toMatchObject({ available: true });
        await deleteAuditDataset(ctxOf(A), id);
        expect(await readMonths(id, 'R')).toEqual({ available: false, why: 'DATASET_NOT_COMPLETE' });
        expect(await readMonths(await summarised('STOCK_LIST', [{ itemCode: 'R', quantity: '1' }]), 'R')).toEqual({ available: false, why: 'KIND_HAS_NO_MONTHS' });
    });

    it('fits exactly at the limit', async () => {
        const id = await sealed('STOCK_MOVEMENTS', ROLL_FORWARD);
        const real = AuditDatasetSummaryRepository.addItemMonths.bind(AuditDatasetSummaryRepository);
        jest.spyOn(AuditDatasetSummaryRepository, 'addItemMonths').mockImplementation((db, ctx, dataset) => real(db, ctx, dataset, 8));
        expect(await summarise(id)).toEqual({ status: 'READY' });
    });

    it('keeps none of a dataset deleted while it is added up', async () => {
        const id = await sealed('STOCK_MOVEMENTS', ROLL_FORWARD);
        const real = AuditDatasetSummaryRepository.sumUp.bind(AuditDatasetSummaryRepository);
        let turnsAfter: unknown;
        jest.spyOn(AuditDatasetSummaryRepository, 'sumUp').mockImplementation(async (db, ctx, datasetId, table) => {
            const summed = await real(db, ctx, datasetId, table);
            // Everything is written and adds up; only the last update can tell.
            if (table === 'AuditDatasetGroupMonth') {
                await deleteAuditDataset(ctxOf(A), id);
                turnsAfter = await prisma.$transaction((owner) => AuditDatasetRepository.countTurns(owner));
            }
            return summed;
        });
        expect(await summarise(id)).toEqual({ status: 'STOPPED' });
        // It was still at work then, so no import would have started beside it.
        expect(turnsAfter).toMatchObject({ working: 1 });
        expect(await summaryRows(id)).toEqual([0, 0, 0]);
        expect(await stored(id)).toMatchObject({ status: 'DELETED', summaryStatus: 'PENDING', leaseHolder: null });
    });

    it('takes the summaries of a dataset deleted afterwards, and only then says it is cleared', async () => {
        const id = await summarised('STOCK_MOVEMENTS', ROLL_FORWARD);
        const real = AuditDatasetSummaryRepository.clearNext.bind(AuditDatasetSummaryRepository);
        const stopped = jest.spyOn(AuditDatasetSummaryRepository, 'clearNext').mockRejectedValue(new Error('away'));
        expect(await deleteAuditDataset(ctxOf(A), id)).toEqual({ deleted: true, linesCleared: false });
        expect(await prisma.auditDatasetMovementRow.count({ where: { datasetId: id } })).toBe(0);
        // Nor by anybody who only looked at the lines.
        await prisma.$transaction((owner) => AuditDatasetRepository.markLinesCleared(owner, { tenantId: A }, { id, kind: 'STOCK_MOVEMENTS' }));
        expect((await stored(id)).rowsClearedAt).toBeNull();
        stopped.mockImplementation(real);
        expect(await sweepDatasets({ tenantId: A })).toMatchObject({ cleared: 1, notCleared: 0 });
        expect(await summaryRows(id)).toEqual([0, 0, 0]);
        expect((await stored(id)).rowsClearedAt).toBeInstanceOf(Date);
    });
});

describe('the database', () => {
    const insert = (tenantId: string, datasetId: string) => `INSERT INTO "AuditDatasetItem" ("tenantId","datasetId","itemCode","rowCount","nameVariants","groupVariants","unitVariants") VALUES ('${tenantId}','${datasetId}','X',1,0,0,0)`;
    const asApp = (tenantId: string, sql: string) => as(tenantId, (db) => db.$executeRawUnsafe(sql));

    it('takes a summary row only for a complete dataset that waits for one, and never changes one', async () => {
        const waiting = await sealed('STOCK_LIST', [{ itemCode: 'K', quantity: '1' }]);
        await expect(asApp(A, insert(A, waiting))).resolves.toBe(1);
        const ready = await summarised('STOCK_LIST', [{ itemCode: 'K', quantity: '2' }]);
        await expect(asApp(A, insert(A, ready))).rejects.toThrow(/AUDIT_DATASET_NOT_OPEN/);
        await expect(prisma.$executeRawUnsafe(insert(A, ready))).rejects.toThrow(/AUDIT_DATASET_NOT_OPEN/);
        await prisma.auditDataset.update({ where: { id: waiting }, data: { status: 'DELETED', deletedAt: new Date(), deletedByUserId: person } });
        await expect(prisma.$executeRawUnsafe(insert(A, waiting).replace(`'X'`, `'Y'`))).rejects.toThrow(/AUDIT_DATASET_NOT_OPEN/);

        for (const table of ['AuditDatasetItem', 'AuditDatasetItemMonth', 'AuditDatasetGroupMonth']) {
            await expect(asApp(A, `DELETE FROM "${table}" WHERE "datasetId" = '${ready}'`)).rejects.toThrow(/permission denied/);
            await expect(asApp(A, `UPDATE "${table}" SET "rowCount" = 9 WHERE "datasetId" = '${ready}'`)).rejects.toThrow(/permission denied/);
            await expect(prisma.$executeRawUnsafe(`UPDATE "${table}" SET "rowCount" = 9 WHERE "datasetId" = '${ready}'`)).rejects.toThrow(/AUDIT_DATASET_ROWS_FIXED/);
        }
    });

    it('keeps two workspaces apart in all three tables', async () => {
        const id = await summarised('STOCK_MOVEMENTS', ROLL_FORWARD);
        const count = (tenantId: string) =>
            as(tenantId, async (db) => [await db.auditDatasetItem.count(), await db.auditDatasetItemMonth.count(), await db.auditDatasetGroupMonth.count()]);
        expect(await count(A)).toEqual([1, 8, 8]);
        expect(await count(B)).toEqual([0, 0, 0]);
        await expect(asApp(B, insert(A, id))).rejects.toThrow(/row-level security|AUDIT_DATASET_NOT_OPEN/);
        expect(await as(B, (db) => AuditDatasetSummaryRepository.itemMonths(db, { tenantId: A }, id, ['R']))).toEqual({ available: false, why: 'DATASET_NOT_COMPLETE' });
        expect(await summarise(id, B)).toEqual({ status: 'NOT_WAITING' });
    });

    it('never goes back from READY, and gives up no line without a summary', async () => {
        const id = await sealed('STOCK_LIST', [{ itemCode: 'K', quantity: '1' }]);
        const put = (data: Prisma.AuditDatasetUncheckedUpdateInput) => prisma.auditDataset.update({ where: { id }, data });
        const removal = { linesRemovedAt: new Date(), linesRemovedByUserId: person };
        await expect(put(removal)).rejects.toThrow(/AUDIT_DATASET_FROZEN/);
        await expect(put({ rowsClearedAt: new Date() })).rejects.toThrow(/AUDIT_DATASET_FROZEN/);
        await expect(put({ summaryStatus: 'READY' })).rejects.toThrow(/AuditDataset_summary_shape/);
        await expect(put({ summaryStatus: 'FAILED' })).rejects.toThrow(/AuditDataset_summary_shape/);
        await summarise(id);
        for (const status of ['PENDING', 'FAILED', 'PARTIAL', null]) await expect(put({ summaryStatus: status })).rejects.toThrow(/AUDIT_DATASET_FROZEN/);
        await expect(put({ rowsClearedAt: new Date() })).rejects.toThrow(/AUDIT_DATASET_FROZEN/);
        await expect(put({ linesRemovedAt: new Date() })).rejects.toThrow(/AuditDataset_lines_removed_shape/);
        await put(removal);
        await expect(put({ linesRemovedAt: new Date(0) })).rejects.toThrow(/AUDIT_DATASET_FROZEN/);
        await expect(put({ rowsClearedAt: new Date() })).resolves.toBeTruthy();
    });
});

describe('whose turn it is, and trying again', () => {
    const two = () => sealed('STOCK_LIST', [{ itemCode: 'K', quantity: '1' }]);
    const asked = () => enqueue.mock.calls.map(([name, payload]) => [name, (payload as { datasetId: string }).datasetId]);

    it('waits out the quiet hours like an import, and that counts as nothing', async () => {
        const id = await two();
        machine.quietUntil = new Date(Date.now() + 3_600_000);
        expect(await summarise(id)).toEqual({ status: 'WAITING', waitMs: expect.any(Number) });
        expect(await stored(id)).toMatchObject({ summaryStatus: 'PENDING', nextTryAt: machine.quietUntil, summaryTries: 0, summaryCutOffs: 0, leaseHolder: null });
        // An hour that is not the end of the quiet hours is a turn it waits for, which its page does not promise.
        expect((await getAuditDataset(ctxOf(A), id)).summary).toMatchObject({ status: 'PENDING', waitsUntil: null });
        machine.quietUntil = new Date(Math.ceil(Date.now() / 86_400_000) * 86_400_000 + 5.5 * 3_600_000);
        await summarise(id);
        expect((await getAuditDataset(ctxOf(A), id)).summary).toMatchObject({ status: 'PENDING', waitsUntil: machine.quietUntil.toISOString() });
        resetMachine();
        expect(await summarise(id)).toEqual({ status: 'READY' });
        expect((await getAuditDataset(ctxOf(A), id)).summary).toMatchObject({ status: 'READY', waitsUntil: null });
    });

    it('is not taken in a deleted workspace', async () => {
        const id = await two();
        await prisma.tenant.update({ where: { id: A }, data: { deletedAt: new Date() } });
        try {
            expect(await summarise(id)).toEqual({ status: 'NOT_WAITING' });
        } finally {
            await prisma.tenant.update({ where: { id: A }, data: { deletedAt: null } });
        }
        expect(await summarise(id)).toEqual({ status: 'READY' });
    });

    it('waits while an import is at work, and an import would wait for it', async () => {
        const id = await two();
        const running = await prisma.auditDataset.create({ data: { ...(await copyOf(id)) } });
        await prisma.$executeRaw`UPDATE "AuditDataset" SET "leaseHolder" = 'x', "leaseExpiresAt" = now() + interval '1 minute' WHERE "id" = ${running.id}`;
        expect(await summarise(id)).toEqual({ status: 'WAITING', waitMs: expect.any(Number) });
        expect(await stored(id)).toMatchObject({ summaryStatus: 'PENDING', summaryTries: 0, leaseHolder: null, nextTryAt: expect.any(Date) });
        await prisma.auditDataset.delete({ where: { id: running.id } });

        const real = AuditDatasetSummaryRepository.addItems.bind(AuditDatasetSummaryRepository);
        let seen: unknown;
        jest.spyOn(AuditDatasetSummaryRepository, 'addItems').mockImplementation(async (...args) => {
            seen = await prisma.$transaction((owner) => AuditDatasetRepository.countTurns(owner));
            await real(...args);
        });
        expect(await summarise(id)).toEqual({ status: 'READY' });
        expect(seen).toMatchObject({ working: 1 });
        // A second job for it finds nothing to do.
        expect(await summarise(id)).toEqual({ status: 'NOT_WAITING' });
    });

    it('is asked for again by the sweep, three runs in all, and never after that', async () => {
        const id = await two();
        const long = () => prisma.$executeRaw`UPDATE "AuditDataset" SET "updatedAt" = now() - interval '1 hour' WHERE "id" = ${id}`;
        // One sealed a moment ago is not lost yet.
        expect(await sweepDatasets({ tenantId: A })).toMatchObject({ askedAgain: 0 });
        jest.spyOn(AuditDatasetSummaryRepository, 'addItems').mockRejectedValue(Object.assign(new Error('Key (itemCode)=(SECRET) already exists'), { code: '23505' }));
        for (const run of [1, 2, 3]) {
            await long();
            enqueue.mockClear();
            expect(await sweepDatasets({ tenantId: A })).toMatchObject({ askedAgain: 1 });
            expect(asked()).toEqual([['audit-dataset-summarise', id]]);
            expect(await summarise(id)).toEqual({ status: 'FAILED', code: 'UNEXPECTED' });
            expect((await stored(id)).summaryTries).toBe(run);
            expect((await getAuditDataset(ctxOf(A), id)).summary).toEqual({ status: 'FAILED', failureCode: 'UNEXPECTED', at: null, triedAgain: run < 3, waitsUntil: null });
        }
        await long();
        expect(await sweepDatasets({ tenantId: A })).toMatchObject({ askedAgain: 0 });
        expect(await summarise(id)).toEqual({ status: 'NOT_WAITING' });
        // The client's data was imported, whatever became of its summary.
        await expect(listAuditDatasetLines(ctxOf(A), id, { after: 0 })).resolves.toMatchObject({ lines: [expect.anything()] });
    });

    const cutOff = (id: string) => prisma.$executeRaw`UPDATE "AuditDataset" SET "leaseHolder" = 'killed', "leaseExpiresAt" = now() - interval '1 minute', "updatedAt" = now() - interval '1 hour' WHERE "id" = ${id}`;
    const breaks = () => jest.spyOn(AuditDatasetSummaryRepository, 'addItems').mockRejectedValue(new Error('broken'));

    it('does not count a run a deploy cut off among the three that failed', async () => {
        const id = await two();
        breaks();
        await summarise(id);
        await summarise(id);
        expect(await stored(id)).toMatchObject({ summaryTries: 2, summaryCutOffs: 0 });
        // The third is taken and killed, more than once.
        for (const _deploy of [1, 2]) {
            await prisma.$executeRaw`UPDATE "AuditDataset" SET "summaryStatus" = 'PENDING', "summaryFailure" = NULL, "summaryTries" = 3 WHERE "id" = ${id}`;
            await cutOff(id);
            expect(await sweepDatasets({ tenantId: A })).toMatchObject({ askedAgain: 1 });
            expect(await summarise(id)).toEqual({ status: 'FAILED', code: 'UNEXPECTED' });
        }
        expect(await stored(id)).toMatchObject({ summaryTries: 3, summaryCutOffs: 2 });
        jest.restoreAllMocks();
        await prisma.$executeRaw`UPDATE "AuditDataset" SET "summaryStatus" = 'PENDING', "summaryFailure" = NULL WHERE "id" = ${id}`;
        await cutOff(id);
        expect(await summarise(id)).toEqual({ status: 'READY' });
    });

    it('is left as failed when ten runs were cut off without a word, and is not asked for again', async () => {
        const id = await two();
        for (let run = 1; run <= 10; run++) {
            expect(await prisma.$transaction((owner) => AuditDatasetSummaryRepository.takeLease(owner, { tenantId: A }, id, `run ${run}`))).toBe(true);
            await cutOff(id);
        }
        expect(await sweepDatasets({ tenantId: A })).toMatchObject({ askedAgain: 1 });
        expect(await summarise(id)).toEqual({ status: 'FAILED', code: 'STOPPED_REPEATEDLY' });
        expect(await stored(id)).toMatchObject({ summaryStatus: 'FAILED', summaryTries: 1, summaryCutOffs: 10, leaseHolder: null });
        await prisma.$executeRaw`UPDATE "AuditDataset" SET "updatedAt" = now() - interval '1 hour' WHERE "id" = ${id}`;
        expect(await sweepDatasets({ tenantId: A })).toMatchObject({ askedAgain: 0 });
        expect(await summarise(id)).toEqual({ status: 'NOT_WAITING' });
        expect((await getAuditDataset(ctxOf(A), id)).summary).toMatchObject({ failureCode: 'STOPPED_REPEATEDLY', triedAgain: false });
    });

    it('is made again when a partner or a manager asks, of a completed audit too, and by nobody else', async () => {
        const id = await two();
        breaks();
        for (const _run of [1, 2]) await summarise(id);
        // One more comes by itself, so there is nothing to ask for.
        expect((await getAuditDataset(ctxOf(A), id)).can.summariseAgain).toBe(false);
        await expect(summariseAuditDatasetAgain(ctxOf(A), id)).rejects.toMatchObject({ status: 409, details: { reason: 'SUMMARY_NOT_FAILED' } });
        // Nor while the third is at work, for one who asks at that moment.
        await prisma.auditDataset.update({ where: { id }, data: { summaryStatus: 'PENDING', summaryFailure: null, summaryTries: 3 } });
        expect(await as(A, (db) => AuditDatasetSummaryRepository.startOver(db, { tenantId: A }, id))).toBe(false);
        await prisma.auditDataset.update({ where: { id }, data: { summaryTries: 2 } });
        await summarise(id);
        await prisma.audit.update({ where: { id: place[A]!.audit }, data: { status: 'COMPLETED' } });
        expect((await getAuditDataset(ctxOf(A), id)).can).toMatchObject({ summariseAgain: true, removeLines: false });

        const denied = () => prisma.auditLog.count({ where: { tenantId: A, action: 'AUTHZ_DENIED', entityId: id } });
        for (const role of [Role.EDITOR, Role.READER]) {
            const before = await denied();
            await expect(summariseAuditDatasetAgain(ctxOf(A, role), id)).rejects.toMatchObject({ status: 403, details: { reason: 'NOT_AUDIT_MANAGER' } });
            expect((await getAuditDataset(ctxOf(A, role), id)).can.summariseAgain).toBe(false);
            expect(await denied()).toBe(before + 1);
        }
        await expect(summariseAuditDatasetAgain(ctxOf(A, Role.ADMIN, { apiKeyId: 'k' }), id)).rejects.toMatchObject({ status: 403 });
        await expect(summariseAuditDatasetAgain(ctxOf(B), id)).rejects.toMatchObject({ status: 404 });
        await expect(summariseAuditDatasetAgain(ctxOf(COMPLIANCE), id)).rejects.toMatchObject({ details: { reason: 'NOT_IN_EDITION' } });

        enqueue.mockClear();
        await summariseAuditDatasetAgain(ctxOf(A), id);
        expect(asked()).toEqual([['audit-dataset-summarise', id]]);
        expect(await stored(id)).toMatchObject({ summaryStatus: 'PENDING', summaryFailure: null, summaryTries: 0, summaryCutOffs: 0 });
        const [entry] = await prisma.auditLog.findMany({ where: { tenantId: A, entityId: id, action: 'AUDIT_DATASET_SUMMARY_ASKED_AGAIN' } });
        expect(entry).toMatchObject({ userId: person, detailsJson: expect.objectContaining({ failure: 'UNEXPECTED' }) });
        // Asked twice, it is already on its way.
        await expect(summariseAuditDatasetAgain(ctxOf(A), id)).rejects.toMatchObject({ details: { reason: 'SUMMARY_NOT_FAILED' } });
        jest.restoreAllMocks();
        expect(await summarise(id)).toEqual({ status: 'READY' });
        expect((await getAuditDataset(ctxOf(A), id)).can).toMatchObject({ summariseAgain: false, removeLines: true });
    });

    async function copyOf(id: string): Promise<Prisma.AuditDatasetUncheckedCreateInput> {
        const { tenantId, auditId, requestId, sourceItemId, datasetKind, label, sourceFileName, sourceFileBytes, sourceFileKind, presentColumns, periodEnd, createdByUserId } = await stored(id);
        return { tenantId, auditId, requestId, sourceItemId, datasetKind, label, sourceFileName, sourceFileBytes, sourceFileKind, presentColumns, periodEnd, createdByUserId, sourceFileSha256: 'f'.repeat(64), readingJson: {}, mappingJson: {} };
    }
});

describe('removing the lines of a completed audit', () => {
    const removable = async () => {
        const id = await summarised('STOCK_MOVEMENTS', ROLL_FORWARD);
        await prisma.audit.update({ where: { id: place[A]!.audit }, data: { status: 'COMPLETED' } });
        return id;
    };
    const linesOf = (id: string) => prisma.auditDatasetMovementRow.count({ where: { datasetId: id } });
    async function refusal(p: Promise<unknown>) {
        const err = await p.then(
            () => null,
            (e: unknown) => e as { status?: number; details?: Record<string, unknown> },
        );
        return err && [err.status, err.details?.reason];
    }

    it('takes the lines, keeps the summaries as they were, and frees the workspace', async () => {
        await summarised('STOCK_LIST', [{ itemCode: 'K', quantity: '1' }]);
        const id = await removable();
        const [figures, months, groups] = [await item(id, 'R'), await itemMonths(id, 'R'), await groupMonths(id)];
        const held = () => as(A, (db) => AuditDatasetRepository.countLinesHeld(db, { tenantId: A }));
        expect(await held()).toBe(ROLL_FORWARD.length + 1);
        expect((await getAuditDataset(ctxOf(A), id)).can).toMatchObject({ removeLines: true });

        expect(await removeAuditDatasetLines(ctxOf(A), id)).toEqual({ removed: true, linesCleared: true });

        expect(await linesOf(id)).toBe(0);
        expect(await held()).toBe(1);
        expect([await item(id, 'R'), await itemMonths(id, 'R'), await groupMonths(id)]).toEqual([figures, months, groups]);
        expect(closingAt([await monthsOf(id, 'R')], '2025-12')).toMatchObject({ found: { quantity: { value: '95', whole: true } } });

        const row = await stored(id);
        expect(row).toMatchObject({ status: 'COMPLETE', summaryStatus: 'READY', linesRemovedByUserId: person, rowsClearedAt: expect.any(Date), rowsTotal: ROLL_FORWARD.length });
        const detail = await getAuditDataset(ctxOf(A), id);
        expect(detail).toMatchObject({ linesRemovedAt: row.linesRemovedAt!.toISOString(), linesRemovedBy: { id: person, name: 'The Manager' } });
        expect(detail.can.removeLines).toBe(false);
        // Whoever asks for a line is told when they went.
        await expect(listAuditDatasetLines(ctxOf(A), id, { after: 0 })).rejects.toMatchObject({ status: 409, details: { reason: 'DATASET_LINES_REMOVED', removedAt: row.linesRemovedAt!.toISOString() } });
        expect(await refusal(removeAuditDatasetLines(ctxOf(A), id))).toEqual([409, 'DATASET_LINES_REMOVED']);

        const [entry] = await prisma.auditLog.findMany({ where: { tenantId: A, entityId: id, action: 'AUDIT_DATASET_LINES_REMOVED' } });
        expect(entry).toMatchObject({ userId: person, detailsJson: expect.objectContaining({ rowsStored: ROLL_FORWARD.length, contentHash: row.contentHash, auditId: place[A]!.audit }) });
        expect(JSON.stringify(entry)).not.toContain('Bolts');
        // Nothing left for the sweep, and a deletion still takes the rest.
        expect(await sweepDatasets({ tenantId: A })).toEqual({ askedAgain: 0, cleared: 0, notCleared: 0 });
        await prisma.audit.update({ where: { id: place[A]!.audit }, data: { status: 'IN_PROGRESS' } });
        await deleteAuditDataset(ctxOf(A), id);
        expect(await sweepDatasets({ tenantId: A })).toMatchObject({ notCleared: 0 });
        expect(await summaryRows(id)).toEqual([0, 0, 0]);
    });

    it('no line is read from the moment it is asked, also while they are still there', async () => {
        const id = await removable();
        jest.spyOn(AuditDatasetRepository, 'clearNextLines').mockRejectedValue(new Error('away'));
        expect(await removeAuditDatasetLines(ctxOf(A), id)).toEqual({ removed: true, linesCleared: false });
        expect(await linesOf(id)).toBe(ROLL_FORWARD.length);
        expect(await refusal(listAuditDatasetLines(ctxOf(A), id, { after: 0 }))).toEqual([409, 'DATASET_LINES_REMOVED']);
        expect(await as(A, (db) => AuditDatasetRepository.linesAfter(db, { tenantId: A }, { id, kind: 'STOCK_MOVEMENTS' }, 0, 10))).toEqual([]);
        jest.restoreAllMocks();
        expect(await sweepDatasets({ tenantId: A })).toMatchObject({ cleared: 1 });
        expect(await linesOf(id)).toBe(0);
        expect(await summaryRows(id)).toEqual([1, 8, 8]);
    });

    it('says whether the client’s file is still there to start over from', async () => {
        const id = await removable();
        expect((await getAuditDataset(ctxOf(A), id)).sourceFile).toEqual({ deletedAt: null, keptYears: null });
        await prisma.tenantSecuritySettings.upsert({ where: { tenantId: A }, create: { tenantId: A, clientFileRetentionYears: 5 }, update: { clientFileRetentionYears: 5 } });
        expect((await getAuditDataset(ctxOf(A), id)).sourceFile).toEqual({ deletedAt: null, keptYears: 5 });
        const { fileRecordId } = await prisma.auditEvidenceRequestClientItem.findUniqueOrThrow({ where: { id: place[A]!.item } });
        // As the daily job deletes it once the audit is over.
        await prisma.auditEvidenceRequestClientItem.update({ where: { id: place[A]!.item }, data: { fileRecordId: null, deletedFileName: 'x.csv', fileDeletedAt: new Date('2031-02-03T04:05:06Z') } });
        try {
            const detail = await getAuditDataset(ctxOf(A), id);
            expect(detail).toMatchObject({ can: { removeLines: true }, sourceFile: { deletedAt: '2031-02-03T04:05:06.000Z' } });
        } finally {
            await clearDatasets();
            await prisma.auditEvidenceRequestClientItem.delete({ where: { id: place[A]!.item } });
            const fresh = await prisma.auditEvidenceRequestClientItem.create({ data: { tenantId: A, requestId: place[A]!.request, kind: 'FILE', fileRecordId, title: 'x.csv', addedByUserId: person } });
            place[A]!.item = fresh.id;
            await prisma.tenantSecuritySettings.deleteMany({ where: { tenantId: A } });
        }
    });

    it('tells one refused as the same data what is left of that data now', async () => {
        const id = await removable();
        await prisma.audit.update({ where: { id: place[A]!.audit }, data: { status: 'IN_PROGRESS' } });
        const again = await queuedAgain(ROLL_FORWARD);
        const same = async () => {
            const { failureCode, sameAsId, sameAs } = await getAuditDataset(ctxOf(A), again);
            return { failureCode, sameAsId, sameAs };
        };
        expect(await same()).toEqual({ failureCode: 'SAME_AS_EXISTING', sameAsId: id, sameAs: 'WHOLE' });
        await prisma.audit.update({ where: { id: place[A]!.audit }, data: { status: 'COMPLETED' } });
        await removeAuditDatasetLines(ctxOf(A), id);
        await prisma.audit.update({ where: { id: place[A]!.audit }, data: { status: 'IN_PROGRESS' } });
        expect((await same()).sameAs).toBe('WITHOUT_ROWS');
        await deleteAuditDataset(ctxOf(A), id);
        expect((await same()).sameAs).toBe('DELETED');
        // And then the rows do come back.
        await sealed('STOCK_MOVEMENTS', ROLL_FORWARD);
    });

    it('goes through no summary to remove lines, and has no step compiled', async () => {
        const id = await removable();
        const clearNext = jest.spyOn(AuditDatasetSummaryRepository, 'clearNext');
        await removeAuditDatasetLines(ctxOf(A), id);
        expect(clearNext).not.toHaveBeenCalled();
        expect((await stored(id)).rowsClearedAt).toBeInstanceOf(Date);
        await prisma.auditDataset.update({ where: { id }, data: { status: 'DELETED', deletedAt: new Date(), deletedByUserId: person } });
        expect(await sweepDatasets({ tenantId: A })).toMatchObject({ notCleared: 0 });
        expect(clearNext).toHaveBeenCalled();
        expect(await summaryRows(id)).toEqual([0, 0, 0]);
        const jit = async (step: (tx: PrismaTx) => Promise<unknown>) =>
            prisma.$transaction(async (tx) => {
                await tx.$executeRaw`SET LOCAL jit = on`;
                await step(tx);
                return (await tx.$queryRaw<Array<{ jit: string }>>`SHOW jit`)[0]!.jit;
            });
        expect(await jit((tx) => AuditDatasetRepository.clearNextLines(tx, { tenantId: A }, { id, kind: 'STOCK_MOVEMENTS' }, 0))).toBe('off');
        expect(await jit((tx) => AuditDatasetSummaryRepository.clearNext(tx, { tenantId: A }, id, 'AuditDatasetItem', null))).toBe('off');
    });

    it('is refused before the audit is completed, without summaries, and to everybody but a partner or a manager', async () => {
        const waiting = await sealed('STOCK_LIST', [{ itemCode: 'K', quantity: '1' }]);
        const id = await removable();
        const status = (value: 'IN_PROGRESS' | 'COMPLETED' | 'CANCELLED') => prisma.audit.update({ where: { id: place[A]!.audit }, data: { status: value } });
        for (const other of ['IN_PROGRESS', 'CANCELLED'] as const) {
            await status(other);
            expect(await refusal(removeAuditDatasetLines(ctxOf(A), id))).toEqual([409, 'AUDIT_NOT_COMPLETED']);
            expect((await getAuditDataset(ctxOf(A), id)).can.removeLines).toBe(false);
        }
        await status('COMPLETED');
        expect(await refusal(removeAuditDatasetLines(ctxOf(A), waiting))).toEqual([409, 'DATASET_NOT_SUMMARISED']);

        const denials = () => prisma.auditLog.count({ where: { tenantId: A, action: 'AUTHZ_DENIED', entityId: id } });
        const before = await denials();
        expect(await refusal(removeAuditDatasetLines(ctxOf(A, Role.EDITOR), id))).toEqual([403, 'NOT_AUDIT_MANAGER']);
        expect((await getAuditDataset(ctxOf(A, Role.EDITOR), id)).can.removeLines).toBe(false);
        expect(await denials()).toBe(before + 1);
        expect((await refusal(removeAuditDatasetLines(ctxOf(A, Role.READER), id)))?.[0]).toBe(403);
        expect((await refusal(removeAuditDatasetLines(ctxOf(A, Role.ADMIN, { apiKeyId: 'k' }), id)))?.[0]).toBe(403);
        expect(await refusal(removeAuditDatasetLines(ctxOf(B), id))).toEqual([404, undefined]);
        expect((await refusal(removeAuditDatasetLines(ctxOf(COMPLIANCE), id)))?.[1]).toBe('NOT_IN_EDITION');
        expect(await linesOf(id)).toBe(ROLL_FORWARD.length);
    });
});
