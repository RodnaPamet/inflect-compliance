/**
 * The stock file on demand from ERP's own stock (Inflect Business P26.2):
 * refused until the month is closed and every code is chosen, then a draft
 * whose stock and movements are the ledger's. Synthetic data; nothing is sent
 * and no file is handed off.
 */
import type { PrismaClient } from '@prisma/client';
import { prismaTestClient } from '../helpers/db';
import { closeCommand, closeTables, closeWorld, type CloseCompany } from '../helpers/erp-close';
import { costingWorld, type CostingWorld } from '../helpers/erp-costing-fixture';
import { filingWorld } from '../helpers/erp-filing-fixture';
import { ledgerWorld, reasonOf } from '../helpers/erp-ledger-fixture';
import { address, saftProfile } from '../helpers/erp-saft-files';
import { stockCommand, type StockItemRecord, type StockWarehouse } from '../helpers/erp-stock-fixture';
import { taxWorld } from '../helpers/erp-tax-fixture';
import { openErpFiscalPeriod } from '@/app-layer/usecases/erp/books';
import { decideErpPeriodReopening, requestErpPeriodReopening } from '@/app-layer/usecases/erp/close/reopenings';
import { prepareErpFilingPacket, readErpFilingFile, withdrawErpFilingPacket } from '@/app-layer/usecases/erp/filing/packets';
import { listErpSaftMappings, setErpSaftMappings } from '@/app-layer/usecases/erp/saft/mappings';
import { listErpSaftParties, saveErpSaftParty, saveErpSaftProfile } from '@/app-layer/usecases/erp/saft/profile';
import { getErpSaftReadiness } from '@/app-layer/usecases/erp/saft/readiness';
import { dispatchErpSalesOrder, reserveErpSalesOrder } from '@/app-layer/usecases/erp/sales-order-stock';
import { erpStockLedgerSource } from '@/app-layer/usecases/erp/saft/stock-ledger-source';
import { saftStockRegistry } from '@/app-layer/usecases/erp/saft/stock-source';
import { runInTenantContext } from '@/lib/db-context';
import { saftFileName } from '@/lib/erp/saft/file-names';
import type { SaftMappingKind } from '@/lib/erp/saft/mappings';
import { validateSaft } from '@/lib/erp/saft/validator';

jest.mock('@/lib/erp/stock-brake', () => ({ ERP_STOCK_WRITES_ACTIVE: true }));
jest.mock('@/lib/erp/posting-brake', () => ({ ERP_POSTING_ACTIVE: true }));
jest.setTimeout(300_000);

const REAL_TIMERS = [
    'hrtime', 'nextTick', 'performance', 'queueMicrotask', 'setImmediate', 'clearImmediate', 'setInterval', 'clearInterval', 'setTimeout', 'clearTimeout',
] as const;
const [JULY, AUGUST] = ['2026-07', '2026-08'];
/** From the day the warehouses came into the books. */
const ASKED = '2026-07-06..2026-07-31';
const BOTH = '2026-07-06..2026-08-31';
const TAXPAYER = '123456781';

const prisma: PrismaClient = prismaTestClient();
const world = ledgerWorld(prisma, 'erpstksaft', { explicitT1: true });
const closes = closeWorld(prisma, world);
const tax = taxWorld(prisma, world);
const filings = filingWorld(prisma, world, tax);
let c: CostingWorld;
let company: CloseCompany;
let w: StockWarehouse;
let w2: StockWarehouse;
let item: StockItemRecord;

beforeAll(async () => {
    jest.useFakeTimers({ now: new Date('2026-07-06T10:00:00Z'), advanceTimers: true, doNotFake: [...REAL_TIMERS] });
    await world.setUp();
    c = await costingWorld(prisma, world);
    await openErpFiscalPeriod(c.clerk, c.bookId, { periodCode: AUGUST });
    await c.policy();
    company = await closes.companyOf(c.bookId);
    item = await c.stock.item();
    w = await c.warehouse((x) => [{ itemId: item.id, binId: x.a1, quantity: '10' }]);
    w2 = await c.warehouse();
    const opening = await prisma.erpCostHold.findFirstOrThrow({ where: { itemId: item.id } });
    await c.adjust({ kind: 'STATED_COST', causeCode: 'OPENING_BALANCE', otherAccount: '101', lines: [{ targetId: opening.id, amount: '600' }] });
    jest.setSystemTime(new Date('2026-07-20T10:00:00Z'));
    const { lineId } = await c.received(w, item.id, '10', '60');
    await c.sold(w, item.id, '4');
    await c.moved(w, w2, item.id, '3', '2');
    await c.correct({ warehouseId: w.id, reasonCode: 'COUNT_DIFFERENCE', lines: [{ itemId: item.id, binId: w.a1, quantity: '1', direction: 'OUT' }] });
    await c.run();
    // A late freight is refused while goods are between warehouses, so the last one arrives first.
    const waiting = await prisma.erpStockTransferLine.findFirstOrThrow({ where: { itemId: item.id } });
    await c.arrived(waiting.transferId, waiting.id, w2, '1');
    await c.run();
    await c.adjust({ kind: 'LANDED_COST', causeCode: 'FREIGHT', amount: '20', shareBasis: 'VALUE', otherAccount: '6021', lines: [{ targetId: lineId }] });
    await c.moved(w, w2, item.id, '1', '0');
    await c.run();
    await filings.approveScope(c.bookId, 'SAF_T');
    await filings.approveRules(c.bookId, 'SAF_T', ASKED);
    jest.setSystemTime(new Date('2026-12-10T10:00:00Z'));
});
afterAll(async () => {
    jest.useRealTimers();
    for (const remove of [...filings.tables(), ...closeTables(prisma)]) await remove({ where: { tenantId: { in: world.tenants } } });
    await c?.tearDown();
    await prisma.$disconnect();
});

const draft = (label = ASKED) => filings.draft(c.bookId, 'SAF_T', label);
const blockersOf = (p: Awaited<ReturnType<typeof draft>>) => p.findings.filter((f) => f.severity === 'BLOCKER').map((f) => (f.subject ? `${f.code} ${f.subject}` : f.code)).sort();
const withdraw = (p: Awaited<ReturnType<typeof draft>>) => withdrawErpFilingPacket(c.clerk, p.id, { expectedVersion: p.version, code: 'PREPARED_IN_ERROR' });
const gapsOf = async (label = ASKED) => (await getErpSaftReadiness(company.reader, { bookId: c.bookId, periodLabel: label })).gaps.map((g) => g.code);

async function map(kind: SaftMappingKind, targets: Record<string, string>) {
    const { items } = await listErpSaftMappings(c.clerk, { bookId: c.bookId, mappingKind: kind, limit: 100 });
    await setErpSaftMappings(c.clerk, { bookId: c.bookId, mappingKind: kind, changes: Object.entries(targets).map(([sourceKey, targetCode]) => ({ sourceKey, targetCode, detail: null, expectedRevision: items.find((i) => i.sourceKey === sourceKey)?.revision ?? 0 })) });
}
const texts = (xml: string, name: string) => [...xml.matchAll(new RegExp(`<nsSAFT:${name}>([^<]*)</nsSAFT:${name}>`, 'g'))].map((m) => m[1]);
const blocks = (xml: string, name: string) => xml.split(`<nsSAFT:${name}>`).slice(1).map((part) => part.split(`</nsSAFT:${name}>`)[0]);

describe('the stock file', () => {
    it('is refused while its month is open, and by a company that keeps no stock here', async () => {
        expect(await reasonOf(draft())).toBe('ERP_SAFT_STOCK_SOURCE_MISSING');
        expect(await gapsOf()).toEqual(['STOCK_SOURCE_MISSING']);
        const none = await closes.company([JULY, AUGUST]);
        await filings.approveScope(none.bookId, 'SAF_T');
        await filings.approveRules(none.bookId, 'SAF_T', ASKED);
        await closes.companyOf(none.bookId).then((n) => n.closeMonth(JULY));
        expect(await reasonOf(filings.draft(none.bookId, 'SAF_T', ASKED))).toBe('ERP_SAFT_STOCK_SOURCE_MISSING');
        await company.closeMonth(JULY);
        // Before the warehouses came in nothing was kept here, so those days have no file.
        expect(await reasonOf(draft('2026-07-01..2026-07-31'))).toBe('ERP_SAFT_STOCK_SOURCE_MISSING');
    });

    it('names every code and detail it lacks, and writes nothing', async () => {
        const p = await draft();
        expect(p.packetStatus).toBe('DRAFT');
        expect(blockersOf(p)).toEqual(expect.arrayContaining(['PROFILE_MISSING', `ITEM_UNMAPPED ${item.sku}`, 'UNIT_UNMAPPED PCS', 'ACCOUNT_UNMAPPED 304', `CUSTOMER_DETAILS_MISSING ${c.customerId}`, `SUPPLIER_DETAILS_MISSING ${c.supplierId}`]));
        expect(await reasonOf(readErpFilingFile(c.clerk, p.id, 'SAFT_XML'))).not.toBe('resolved');
        await withdraw(p);
        expect(await gapsOf()).toEqual(expect.arrayContaining(['PROFILE_MISSING', 'ITEM_UNMAPPED', 'UNIT_UNMAPPED', 'ACCOUNT_UNMAPPED']));

        await saveErpSaftProfile(c.clerk, { bookId: c.bookId, expectedRevision: 0, profile: saftProfile() });
        for (const partyKind of ['CUSTOMER', 'SUPPLIER'] as const) {
            for (const party of (await listErpSaftParties(c.clerk, { bookId: c.bookId, partyKind, limit: 100 })).items) {
                await saveErpSaftParty(c.clerk, { bookId: c.bookId, partyKind, partyId: party.partyId, expectedRevision: party.revision, details: { address: { ...address(), country: 'BG' }, identifier: { kind: 'OWN_CODE', value: null }, related: false } });
            }
        }
        await map('UNIT', { PCS: 'H87' });
        await map('ITEM_COMMODITY', { [item.sku]: '84713000' });
        // An account for deliveries says nothing of what the goods are.
        await map('ACCOUNT', { 304: '301' });
        expect(await gapsOf()).toEqual(['STOCK_KIND_UNKNOWN']);
        await map('ACCOUNT', { 304: '304' });
        expect(await gapsOf()).toEqual([]);
    });

    it('is a valid draft of every movement, with the ledger\'s own values', async () => {
        const p = await draft();
        expect(blockersOf(p)).toEqual([]);
        expect(p.packetStatus).toBe('DRAFT');
        const bytes = Buffer.from((await readErpFilingFile(c.clerk, p.id, 'SAFT_XML')).bytes);
        const verdict = validateSaft(bytes, { datasetKind: 'ON_DEMAND', periodLabel: ASKED, taxpayerId: TAXPAYER, fileName: saftFileName(TAXPAYER, ASKED) });
        expect(verdict).toMatchObject({ status: 'VALID', counts: { products: 1, stockEntries: 3 } });
        const xml = bytes.toString('utf8');

        const stock = blocks(xml, 'PhysicalStockEntry').map((e) => ['WarehouseID', 'ProductType', 'OpeningStockQuantity', 'OpeningStockValue', 'ClosingStockQuantity', 'ClosingStockValue'].map((n) => texts(e, n)[0]));
        expect(stock.map(([place]) => place).sort()).toEqual([w.code, w2.code, 'НА ПЪТ'].sort());
        expect(stock.find(([place]) => place === w.code)?.slice(1, 5)).toEqual(['30', '10', '600.00', '11']);
        expect(stock.find(([place]) => place === w2.code)?.slice(2, 5)).toEqual(['0', '0.00', '3']);
        expect(stock.find(([place]) => place === 'НА ПЪТ')?.[4]).toBe('1');
        const cents = (text: string) => Math.round(Number(text) * 100);
        const closing = stock.reduce((sum, s) => sum + cents(s[5]), 0);
        expect(closing).toBe((await c.ledger())['304']);
        // What was on hand and everything that moved is what is on hand now; a transfer's other half is still on its way.
        const booked = texts(xml, 'BookValue').reduce((sum, v) => sum + cents(v), 0);
        const onTheWay = cents(stock.find(([place]) => place === 'НА ПЪТ')?.[5] ?? '0');
        expect(60_000 + booked + onTheWay).toBe(closing);

        const movements = blocks(xml, 'StockMovement').map((m) => [texts(m, 'MovementType')[0], texts(m, 'DocumentType')[0], texts(m, 'Quantity')[0]]);
        expect(movements).toEqual(expect.arrayContaining([
            ['10', 'Поръчка към доставчик', '10'], ['30', 'Поръчка от клиент', '-4'], ['80', 'Вътрешен трансфер', '-3'], ['80', 'Вътрешен трансфер', '2'], ['120', 'Протокол за корекция', '-1'], ['90', 'Протокол за стойност', '0'],
        ]));
        const purchase = blocks(xml, 'StockMovement').find((m) => texts(m, 'MovementType')[0] === '10') ?? '';
        expect([texts(purchase, 'AccountID')[0], texts(purchase, 'BookValue')[0], texts(purchase, 'CustomerID')[0], texts(purchase, 'SupplierID')[0] === '0', /^\d+$/.test(texts(purchase, 'TransactionID')[0])]).toEqual(['304', '600.00', '0', false, true]);
        await withdraw(p);
    });

    it('is prepared by a person who may file, and by nobody of another workspace', async () => {
        const ask = { bookId: c.bookId, service: 'SAF_T' as const, periodLabel: ASKED, commandId: closeCommand() };
        await expect(prepareErpFilingPacket(company.reader, ask)).rejects.toMatchObject({ status: 403 });
        await expect(prepareErpFilingPacket(await world.ctxOf(world.T2, 'owner2'), ask)).rejects.toMatchObject({ status: 404 });
    });

    it('dates a movement valued in a later month on both days, and names it', async () => {
        const order = await c.salesOrder(w.id, [{ itemId: item.id, quantity: '2', unitPrice: '100', vatRateBp: 2000 }]);
        await reserveErpSalesOrder(c.clerk, order.id, { commandId: stockCommand() });
        await dispatchErpSalesOrder(c.clerk, order.id, { commandId: stockCommand(), occurredAt: '2026-07-30T09:00:00Z', documentRef: 'WB-77' });
        // Goods left in July and nobody has valued them: July's file waits too.
        expect(await reasonOf(draft())).toBe('ERP_SAFT_STOCK_SOURCE_MISSING');
        await c.run();
        jest.setSystemTime(new Date('2026-12-11T10:00:00Z'));
        await company.closeMonth(AUGUST);
        const p = await draft(BOTH);
        expect(blockersOf(p)).toEqual([]);
        expect(p.findings).toContainEqual(expect.objectContaining({ severity: 'WARNING', code: 'STOCK_VALUED_LATER', values: { day: '2026-07-30' } }));
        const xml = Buffer.from((await readErpFilingFile(c.clerk, p.id, 'SAFT_XML')).bytes).toString('utf8');
        const late = blocks(xml, 'StockMovement').find((m) => texts(m, 'DocumentNumber')[0] === 'WB-77') ?? '';
        expect([texts(late, 'MovementDate')[0], texts(late, 'MovementPostingDate')[0], texts(late, 'Quantity')[0]]).toEqual(['2026-07-30', '2026-08-01', '-2']);
        await withdraw(p);
        // July alone is whole again without it, as the ledger is.
        const july = await draft();
        expect(blockersOf(july)).toEqual([]);
        expect(Buffer.from((await readErpFilingFile(c.clerk, july.id, 'SAFT_XML')).bytes).toString('utf8')).not.toContain('WB-77');
        await withdraw(july);
    });

    it('is found out of date by a new value or a renamed item, and by nothing else', async () => {
        const read = (endsOn: string) => runInTenantContext(c.owner, (db) => erpStockLedgerSource.fingerprint(db, { tenantId: world.T1, bookId: c.bookId, startsOn: '2026-07-06', endsOn }));
        const [july, both] = [await read('2026-07-31'), await read('2026-08-31')];
        expect(july).not.toBe(both);
        expect(await read('2026-07-31')).toBe(july);
        await prisma.erpItem.update({ where: { id: item.id }, data: { itemLabel: 'Another name', version: { increment: 1 } } });
        expect(await read('2026-07-31')).not.toBe(july);
        expect(saftStockRegistry.source).toBe(erpStockLedgerSource);
    });

    it('is refused again once its month is opened', async () => {
        const period = await company.period(AUGUST);
        const asked = await requestErpPeriodReopening(c.owner, { bookId: c.bookId, periodCode: AUGUST, periodVersion: period.version, requestCode: 'LATE_DOCUMENT', evidenceReference: 'DOC-9', commandId: closeCommand() });
        await decideErpPeriodReopening(c.controller, c.bookId, asked.id, { decision: 'APPROVE', expectedVersion: asked.version });
        expect(await reasonOf(draft(BOTH))).toBe('ERP_SAFT_STOCK_SOURCE_MISSING');
        expect(await gapsOf()).toEqual([]);
    });
});
