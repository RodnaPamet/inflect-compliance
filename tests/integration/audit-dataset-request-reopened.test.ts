/**
 * A request accepted, its file imported, and the request then reopened (F3 order 1 of
 * docs/reasoning/ROADMAP.md): said on the client data, and on every count, calculation,
 * cut-off test and balance that stands on it. The requests are moved by the real usecases,
 * the client's side included.
 *
 *   - Never of a request nobody reopened, nor of one reopened before the import.
 *   - Accepted again with nothing else sent, or the very same file, it is silent: the file
 *     is still on the request and an auditor has read the answer again.
 *   - Accepted again with something else sent, it is said what was added.
 *   - Once per page, whatever the number of datasets, and only where the work still stands.
 */
import { createHash, randomUUID } from 'crypto';
import JSZip from 'jszip';
import { Role, type PrismaClient } from '@prisma/client';

jest.mock('@/app-layer/jobs/queue', () => ({ enqueue: jest.fn(async () => ({ id: 'j' })) }));
jest.mock('@/lib/audit-datasets/quiet-hours', () => jest.requireActual('../helpers/dataset-work').hours);
jest.mock('@/app-layer/services/upload-disk-room', () => jest.requireActual('../helpers/dataset-work').disk);

import { prismaTestClient } from '../helpers/db';
import { resetMachine } from '../helpers/dataset-work';
import { inventoryWorld } from '../helpers/inventory-world';
import { makeRequestContext } from '../helpers/make-context';
import { clearAllRateLimits } from '@/lib/security/rate-limit';
import { AuditDatasetRepository } from '@/app-layer/repositories/AuditDatasetRepository';
import { createEvidenceRequest, transitionEvidenceRequest } from '@/app-layer/usecases/audit-evidence-requests';
import { addClientRequestLink, recallClientEvidenceRequest, removeClientRequestItem, submitClientEvidenceRequest } from '@/app-layer/usecases/client-evidence-requests';
import { readRequestsReopened } from '@/app-layer/services/audit-dataset-request-reopened';
import { deleteAuditDataset, getAuditDataset, listAuditDatasets } from '@/app-layer/usecases/audit-datasets';
import { getInventoryReadiness } from '@/app-layer/usecases/audit-inventory';
import { getAgeingRun, makeAgeingRun } from '@/app-layer/usecases/audit-inventory-ageing';
import { exportAgeingRun } from '@/app-layer/usecases/audit-inventory-ageing-export';
import { getComparisonRun, makeComparisonRun } from '@/app-layer/usecases/audit-inventory-comparison';
import { exportComparisonRun } from '@/app-layer/usecases/audit-inventory-comparison-export';
import { exportInventoryCount } from '@/app-layer/usecases/audit-inventory-count-export';
import { getInventoryCount, setInventoryCountAside, startInventoryCount } from '@/app-layer/usecases/audit-inventory-counts';
import { getMarginRun, makeMarginRun } from '@/app-layer/usecases/audit-inventory-margin';
import { recordInventoryEntry } from '@/app-layer/usecases/audit-inventory-counting';
import { getCutoffTest, makeCutoffTest } from '@/app-layer/usecases/audit-inventory-cutoff';
import { listLedgerBalances, recordLedgerBalance } from '@/app-layer/usecases/audit-inventory-ledger';
import { exportInventoryRun } from '@/app-layer/usecases/audit-inventory-run-export';
import { getInventoryRun, makeInventoryRun, setInventoryRunAside } from '@/app-layer/usecases/audit-inventory-runs';
import {
    MakeAgeingRunSchema, MakeComparisonRunSchema, MakeCutoffTestSchema, MakeInventoryRunSchema, MakeMarginRunSchema, RecordInventoryEntrySchema, RecordLedgerBalanceSchema, SetInventoryCountAsideSchema, SetInventoryRunAsideSchema, StartInventoryCountSchema,
} from '@/app-layer/schemas/audit-inventory.schemas';
import type { RequestContext } from '@/app-layer/types';

const prisma: PrismaClient = prismaTestClient();
jest.setTimeout(180_000);
const world = inventoryWorld(prisma);
const { A, at, ctxOf, dataset, stockList } = world;
const DAY = '2025-12-31';
let first: { request: string; item: string };

beforeAll(async () => {
    await world.make();
    first = { request: at[A]!.request, item: at[A]!.item };
    await prisma.tenantMembership.create({ data: { tenantId: A, userId: world.people.ann, role: Role.ADMIN, status: 'ACTIVE' } });
    await prisma.tenantMembership.create({ data: { tenantId: A, userId: world.people.boris, role: Role.CLIENT, clientLevel: 'CONTRIBUTOR', status: 'ACTIVE' } });
    await prisma.auditEvidenceRequestSequence.upsert({ where: { tenantId_auditId: { tenantId: A, auditId: at[A]!.audit } }, create: { tenantId: A, auditId: at[A]!.audit, lastValue: 1 }, update: { lastValue: 1 } });
});
beforeEach(clearAllRateLimits);
afterEach(async () => {
    jest.restoreAllMocks();
    resetMachine();
    Object.assign(at[A]!, first);
    await world.clearWork();
});
afterAll(async () => {
    await prisma.notificationOutbox.deleteMany({ where: { tenantId: A } });
    await world.clear();
    await prisma.$disconnect();
});

const ann = () => ctxOf(A);
/** The person at the company. */
const client = (): RequestContext => makeRequestContext(Role.CLIENT, { tenantId: A, tenantSlug: A, userId: world.people.boris, client: { level: 'CONTRIBUTOR' } });

/** A file the client puts on the request while it is with them. Two of the same bytes are the same file. */
async function send(requestId: string, bytes: string): Promise<string> {
    const sha256 = createHash('sha256').update(bytes).digest('hex');
    const file = await prisma.fileRecord.create({ data: { tenantId: A, pathKey: `tenants/${A}/${randomUUID()}`, originalName: 'stock.csv', mimeType: 'text/csv', sizeBytes: 10, sha256, status: 'STORED', uploadedByUserId: world.people.boris } });
    return (await prisma.auditEvidenceRequestClientItem.create({ data: { tenantId: A, requestId, kind: 'FILE', fileRecordId: file.id, title: 'stock.csv', addedByUserId: world.people.boris } })).id;
}
const submittedAt = async (requestId: string) => (await prisma.auditEvidenceRequest.findUniqueOrThrow({ where: { id: requestId } })).submittedAt!.toISOString();
const submit = (requestId: string) => submitClientEvidenceRequest(client(), requestId, { responseNote: 'Attached.' });
async function accept(requestId: string) {
    await submit(requestId);
    return transitionEvidenceRequest(ann(), requestId, { transition: 'ACCEPT', expectedSubmittedAt: await submittedAt(requestId) });
}
const reopen = (requestId: string) => transitionEvidenceRequest(ann(), requestId, { transition: 'REOPEN', reason: 'The total is not the one in the accounts' });
const sendBack = async (requestId: string) => transitionEvidenceRequest(ann(), requestId, { transition: 'RETURN', reason: 'Still not', expectedSubmittedAt: await submittedAt(requestId) });

/** A request with the client's file, accepted; what is imported from now on comes from it. */
async function accepted(title = 'Stock list'): Promise<string> {
    const { id } = await createEvidenceRequest(ann(), { auditId: at[A]!.audit, title, open: true, requesteeIds: [world.people.boris] });
    const item = await send(id, 'stock');
    await accept(id);
    Object.assign(at[A]!, { request: id, item });
    return id;
}
const LIST = [{ itemCode: 'A-1', quantity: '120', unit: 'pcs', amount: '240' }, { itemCode: 'A-2', quantity: '10', unit: 'pcs', amount: '50' }];
/** Of other rows: an audit holds the same data once. */
const LONGER = [...LIST, { itemCode: 'A-3', quantity: '1', unit: 'pcs', amount: '9' }];
/** As one imported from the file `accepted` sent. */
const list = (label = 'Stock') => stockList(LIST, { label, file: 'stock' });
const said = async (datasetId: string) => (await getAuditDataset(ann(), datasetId)).requestReopened;
const decidedAt = async (requestId: string) => (await prisma.auditEvidenceRequest.findUniqueOrThrow({ where: { id: requestId } })).decidedAt!.toISOString();

const key = () => ({ auditId: at[A]!.audit, commandKey: randomUUID() });
const count = (datasetId: string) => startInventoryCount(ann(), StartInventoryCountSchema.parse({ ...key(), label: 'Year end', countedOn: DAY, countMoment: 'END_OF_DAY', draw: { method: 'RANDOM', datasetId, asked: 1, sizeReason: 'One is enough' } }));
const valuation = (datasetId: string, priceList: string) =>
    makeInventoryRun(ann(), MakeInventoryRunSchema.parse({ ...key(), procedure: 'VALUATION', datasetId, groups: null, purchases: null, smallest: { amount: '1', percent: '0' }, selling: { from: 'PRICE_LIST', datasetId: priceList, sellingCost: '5', completionCost: '0', vatRate: null, discount: '0', later: { days: 90, used: true } } }));
const prices = () => dataset('PRICE_LIST', [{ itemCode: 'A-1', unitPrice: '1', unit: 'pcs' }], { label: 'Prices', vatIncluded: false });
const movements = () => dataset('STOCK_MOVEMENTS', [{ itemCode: 'A-1', onDate: '2025-12-20', flow: 'IN', quantity: '5', amount: '10', docNo: '17', movementType: 'receipt' }], { label: 'Movements', from: '2025-01-01', day: DAY });

describe('client data whose request was reopened after the import', () => {
    it('says so from the moment of the reopening, and when it last went back', async () => {
        const requestId = await accepted();
        const id = await list();
        expect(await said(id)).toBeNull();
        await reopen(requestId);
        const number = (await prisma.auditEvidenceRequest.findUniqueOrThrow({ where: { id: requestId } })).number;
        const back = { request: { id: requestId, number, title: 'Stock list' }, state: 'SENT_BACK', on: await decidedAt(requestId), added: 0 };
        expect(await said(id)).toEqual(back);
        expect((await listAuditDatasets(ann(), { auditId: at[A]!.audit })).datasets.map(({ requestReopened }) => requestReopened)).toEqual([back]);

        // The client answers again and takes it back: it is still not accepted.
        await submit(requestId);
        expect(await said(id)).toEqual(back);
        await recallClientEvidenceRequest(client(), requestId);
        expect(await said(id)).toEqual(back);
        // Sent back once more: that is the last time, and the row no longer holds the first.
        await submit(requestId);
        await sendBack(requestId);
        expect(await said(id)).toEqual({ ...back, on: await decidedAt(requestId) });
        expect(await decidedAt(requestId)).not.toBe(back.on);
    });

    it('is silent once it is accepted again with the same file and nothing else', async () => {
        const requestId = await accepted();
        const id = await list();
        await reopen(requestId);
        // An accepted file stays on its request: the client cannot take it off.
        await expect(removeClientRequestItem(client(), requestId, at[A]!.item)).rejects.toMatchObject({ status: 409 });
        await accept(requestId);
        expect(await said(id)).toBeNull();
        // The very same bytes sent once more are the same file.
        await reopen(requestId);
        await send(requestId, 'stock');
        await accept(requestId);
        expect(await said(id)).toBeNull();
    });

    it('says what was added when something else was sent, and of the next import nothing', async () => {
        const requestId = await accepted();
        const id = await list();
        await reopen(requestId);
        at[A]!.item = await send(requestId, 'corrected');
        await addClientRequestLink(client(), requestId, { url: 'https://share.example.com/stock' });
        // Not accepted yet, so nothing is said of it.
        expect(await said(id)).toMatchObject({ state: 'SENT_BACK', added: 0 });
        await accept(requestId);
        expect(await said(id)).toMatchObject({ state: 'ACCEPTED_AGAIN', on: await decidedAt(requestId), added: 2 });
        const next = await stockList(LONGER, { label: 'Stock, corrected', file: 'corrected' });
        expect(await said(next)).toBeNull();
        expect(await said(id)).toMatchObject({ state: 'ACCEPTED_AGAIN', added: 2 });
        // Reopened and accepted once more with nothing new: on one page, each import is still judged from its own start.
        await reopen(requestId);
        await accept(requestId);
        const page = (await listAuditDatasets(ann(), { auditId: at[A]!.audit })).datasets;
        expect(Object.fromEntries(page.map((one) => [one.id, one.requestReopened?.added ?? null]))).toEqual({ [id]: 2, [next]: null });
    });

    it('says when it was cancelled after that', async () => {
        const requestId = await accepted();
        const id = await list();
        await reopen(requestId);
        await transitionEvidenceRequest(ann(), requestId, { transition: 'CANCEL' });
        const { cancelledAt } = await prisma.auditEvidenceRequest.findUniqueOrThrow({ where: { id: requestId } });
        expect(await said(id)).toMatchObject({ state: 'CANCELLED', on: cancelledAt!.toISOString(), added: 0 });
    });

    it('is silent of a request reopened before the import, returned before it was ever accepted, or never touched', async () => {
        const requestId = await accepted();
        await reopen(requestId);
        at[A]!.item = await send(requestId, 'corrected');
        await submit(requestId);
        await sendBack(requestId);
        await accept(requestId);
        const id = await list();
        expect(await said(id)).toBeNull();
        // Its words, its people and its bell may change; only a decision counts.
        await prisma.auditEvidenceRequest.update({ where: { id: requestId }, data: { title: 'Stock list at year end' } });
        expect(await said(id)).toBeNull();
    });

    it('is silent of an import that stands for nothing', async () => {
        const requestId = await accepted();
        const id = await list();
        await reopen(requestId);
        expect(await said(id)).not.toBeNull();
        await deleteAuditDataset(ann(), id);
        expect(await said(id)).toBeNull();
        // One whose request was reopened while it waited: it fails by name when its turn comes.
        const waiting = await prisma.auditDataset.findUniqueOrThrow({ where: { id } });
        const attempt = await prisma.auditDataset.create({
            data: { tenantId: A, auditId: waiting.auditId, requestId, sourceItemId: waiting.sourceItemId, datasetKind: 'STOCK_LIST', label: 'Attempt', sourceFileName: 'stock.csv', sourceFileBytes: 10, sourceFileSha256: waiting.sourceFileSha256, sourceFileKind: 'csv', readingJson: {}, mappingJson: {}, presentColumns: ['itemCode'], periodEnd: new Date(DAY), createdByUserId: world.people.ann, createdAt: new Date(Date.now() - 86_400_000) },
        });
        expect(await said(attempt.id)).toBeNull();
    });

    it('stays said in a completed audit, whose request can no longer move', async () => {
        const requestId = await accepted();
        const id = await list();
        await reopen(requestId);
        await prisma.audit.update({ where: { id: at[A]!.audit }, data: { status: 'COMPLETED' } });
        expect(await getAuditDataset(ann(), id)).toMatchObject({ requestReopened: { state: 'SENT_BACK' }, can: { import: false } });
    });
});

describe('the work that stands on it', () => {
    /** Every procedure on one list, each beside a file of another request that nobody reopens. */
    async function everything() {
        await accepted('Prices and movements');
        const [priceList, moves] = [await prices(), await movements()];
        const requestId = await accepted();
        const listId = await list();
        const counted = await count(listId);
        const line = counted.lines[0]!;
        await recordInventoryEntry(ann(), counted.id, RecordInventoryEntrySchema.parse({ lineId: line.id, kind: 'COUNTED', round: 1, knownParts: 0, typed: line.bookQuantity, countedOn: DAY, commandKey: randomUUID() }));
        const valued = await valuation(listId, priceList);
        const aged = await makeAgeingRun(ann(), MakeAgeingRunSchema.parse({ ...key(), procedure: 'AGEING', datasetId: listId, groups: null, slowDays: 180, obsoleteDays: 365, yearsLimit: '2', source: { from: 'MOVEMENTS', datasetIds: [moves], basis: 'LAST_ISSUE', leftOut: [] } }));
        // With another list than the count's own, which also stands on the first one through its count.
        await accepted('Another list');
        const other = await stockList(LONGER, { label: 'Other' });
        const compared = await makeComparisonRun(ann(), MakeComparisonRunSchema.parse({ ...key(), procedure: 'COUNT_COMPARISON', countId: counted.id, datasetId: other, movements: [], leftOut: [] }));
        const cutoff = await makeCutoffTest(ann(), MakeCutoffTestSchema.parse({ ...key(), datasetId: moves, periodEndOn: DAY }));
        await recordLedgerBalance(ann(), RecordLedgerBalanceSchema.parse({ ...key(), datasetIds: [listId, other], balance: '300', accounts: '302', readFrom: 'Trial balance' }));
        const now = async () => ({
            count: (await getInventoryCount(ann(), counted.id)).requestsReopened,
            valuation: (await getInventoryRun(ann(), valued.id)).requestsReopened,
            ageing: (await getAgeingRun(ann(), aged.id)).requestsReopened,
            comparison: (await getComparisonRun(ann(), compared.id)).requestsReopened,
            cutoff: (await getCutoffTest(ann(), cutoff.id)).requestsReopened,
            balance: (await listLedgerBalances(ann(), { auditId: at[A]!.audit })).balances[0]!.requestsReopened,
            lists: (await getInventoryReadiness(ann(), { auditId: at[A]!.audit })).lists.flatMap(({ label, requestReopened }) => (requestReopened ? [label] : [])),
        });
        return { requestId, listId, moves, counted, valued, aged, compared, cutoff, now };
    }

    it('says it of each thing that stands on the list, by the list, and of nothing else', async () => {
        const made = await everything();
        expect(await made.now()).toEqual({ count: [], valuation: [], ageing: [], comparison: [], cutoff: [], balance: [], lists: [] });
        await reopen(made.requestId);
        const one = [expect.objectContaining({ dataset: { id: made.listId, label: 'Stock' }, state: 'SENT_BACK', request: expect.objectContaining({ id: made.requestId, title: 'Stock list' }) })];
        expect(await made.now()).toEqual({ count: one, valuation: one, ageing: one, comparison: one, cutoff: [], balance: one, lists: ['Stock'] });

        // The movements' request too: the ageing stands on both, the cut-off test on this one alone.
        const { requestId } = await prisma.auditDataset.findUniqueOrThrow({ where: { id: made.moves } });
        await reopen(requestId);
        const now = await made.now();
        expect(now.ageing.map(({ dataset: its }) => its.label)).toEqual(['Stock', 'Movements']);
        expect(now.valuation.map(({ dataset: its }) => its.label)).toEqual(['Stock', 'Prices']);
        expect(now.cutoff.map(({ dataset: its }) => its.label)).toEqual(['Movements']);
        expect(now.count).toHaveLength(1);
    });

    it('says it of a margin, by its sales and by the purchases its costs come from', async () => {
        const boughtUnder = await accepted('Purchases');
        const purchases = await dataset('PURCHASE_COSTS', [{ itemCode: 'B', onDate: '2025-01-02', quantity: '10', amount: '60' }], { label: 'Purchases', from: '2025-01-01', day: '2025-02-28' });
        const soldUnder = await accepted('Sales');
        const sales = await dataset('SALES_LINES', [{ itemCode: 'B', onDate: '2025-01-15', quantity: '3', amount: '30' }], { label: 'Sales', from: '2025-01-01', day: '2025-02-28', vatIncluded: false });
        const made = await makeMarginRun(ann(), MakeMarginRunSchema.parse({ ...key(), procedure: 'MARGIN', datasetId: sales, period: 'MONTH', groups: null, vatRate: null, thinPercent: '10', sharpPoints: '10', purchases: { datasetId: purchases, includesVat: false, vatRate: null } }));
        const of = async () => (await getMarginRun(ann(), made.id)).requestsReopened.map(({ dataset: its, request }) => [its.label, request.title]);
        expect(await of()).toEqual([]);
        await reopen(boughtUnder);
        expect(await of()).toEqual([['Purchases', 'Purchases']]);
        await reopen(soldUnder);
        expect(await of()).toEqual([['Sales', 'Sales'], ['Purchases', 'Purchases']]);
    });

    it('writes it into each Excel file, and leaves it out while there is nothing to say', async () => {
        const made = await everything();
        /** What stands beside the notice's title on the first sheet of each file. */
        const noticed = async () => {
            const files = [
                await exportInventoryCount(ann(), made.counted.id, 'en'),
                await exportInventoryRun(ann(), made.valued.id, 'en'),
                await exportAgeingRun(ann(), made.aged.id, 'en'),
                await exportComparisonRun(ann(), made.compared.id, 'en'),
            ];
            return Promise.all(
                files.map(async ({ bytes }) => {
                    const sheet = await (await JSZip.loadAsync(bytes)).file('xl/worksheets/sheet1.xml')!.async('string');
                    const texts = [...sheet.matchAll(/<t[^>]*>([^<]*)<\/t>/g)].map((match) => match[1]);
                    return texts.flatMap((text, at) => (text === 'The request was reopened later' ? [texts[at + 1]] : []));
                }),
            );
        };
        expect(await noticed()).toEqual([[], [], [], []]);
        await reopen(made.requestId);
        const { number, decidedAt: back } = await prisma.auditEvidenceRequest.findUniqueOrThrow({ where: { id: made.requestId } });
        const text = `Stock. Request R-${number} (Stock list) was reopened after the import of this data started. It was last sent back to the client on ${back!.toISOString().slice(0, 16).replace('T', ' ')} UTC and is not accepted now.`;
        expect(await noticed()).toEqual([[text], [text], [text], [text]]);
    });

    it('is not said of work that was set aside', async () => {
        const made = await everything();
        await reopen(made.requestId);
        await setInventoryRunAside(ann(), made.valued.id, SetInventoryRunAsideSchema.parse({ setAside: { code: 'WRONG_SETTINGS' } }));
        const { version } = await getInventoryCount(ann(), made.counted.id);
        await setInventoryCountAside(ann(), made.counted.id, SetInventoryCountAsideSchema.parse({ setAside: { code: 'WRONG_LIST' }, expectedVersion: version }));
        expect(await made.now()).toMatchObject({ count: [], valuation: [], ageing: [expect.anything()] });
    });

    it('answers nothing to another workspace of the same firm, also by the ids themselves', async () => {
        const requestId = await accepted();
        const id = await list();
        await reopen(requestId);
        await send(requestId, 'corrected');
        // Past row-level security too: each of the two reads names the workspace.
        const [own, theirs] = [ctxOf(A), ctxOf(world.B)];
        expect([(await readRequestsReopened(prisma, own, [id])).size, (await readRequestsReopened(prisma, theirs, [id])).size]).toEqual([1, 0]);
        const sent = (ctx: RequestContext) => AuditDatasetRepository.itemsSentSince(prisma, ctx, [requestId], new Date(0), 10);
        expect([(await sent(own)).length, (await sent(theirs)).length]).toEqual([2, 0]);
        await expect(getAuditDataset(theirs, id)).rejects.toMatchObject({ status: 404 });
    });

    it('asks once for a page, whatever the number of datasets', async () => {
        const made = await everything();
        await reopen(made.requestId);
        const asked = [jest.spyOn(AuditDatasetRepository, 'decidedSinceImport'), jest.spyOn(AuditDatasetRepository, 'itemsSentSince')];
        await listAuditDatasets(ann(), { auditId: at[A]!.audit });
        expect(asked.map((spy) => spy.mock.calls.length)).toEqual([1, 0]);
        await getInventoryReadiness(ann(), { auditId: at[A]!.audit });
        await getAgeingRun(ann(), made.aged.id);
        expect(asked.map((spy) => spy.mock.calls.length)).toEqual([3, 0]);
    });
});
