/**
 * The hardening review of stock costing and its Audit export (Inflect Business
 * P26.H): the accepted examples, the failure and the recovery, each driven
 * through people's own steps over the real database and real stored files.
 *
 * The company's workspace holds ERP and nothing else: no Audit, no GRC, no CRM.
 */
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const mockRoot = mkdtempSync(join(tmpdir(), 'erp-costing-review-'));
process.env.STORAGE_PROVIDER = 'local';
process.env.FILE_STORAGE_ROOT = mockRoot;

import type { PrismaClient } from '@prisma/client';
import { prismaTestClient } from '../helpers/db';
import { costingWorld, sofiaToday, type CostingWorld } from '../helpers/erp-costing-fixture';
import { ledgerWorld, reasonOf } from '../helpers/erp-ledger-fixture';
import { stockCommand, type StockWarehouse } from '../helpers/erp-stock-fixture';
import { runInTenantContext } from '@/lib/db-context';
import { readHeldModulesById } from '@/lib/server/module-grants.server';
import { readCloseScopeInTx } from '@/app-layer/usecases/erp/close/scope';
import { readCloseSourceInTx } from '@/app-layer/usecases/erp/close/sources';
import { approveErpCostAdjustment } from '@/app-layer/usecases/erp/costing/adjustments';
import {
    approveErpStockExport, getErpStockExport, prepareErpStockExport, readErpStockExportFile, withdrawErpStockExport, type ErpStockExportInput,
} from '@/app-layer/usecases/erp/costing/exports';
import { buildErpStockExport } from '@/app-layer/usecases/erp/costing/exports-build';
import { readErpDeliveryAttribution } from '@/app-layer/usecases/erp/delivery-outcomes';
import { createErpOutlet } from '@/app-layer/usecases/erp/outlets';
import { STOCK_EXPORT_KINDS, type StockExportKind } from '@/lib/erp/costing/export/contract';
import { readExportFile } from '@/lib/erp/costing/export/csv';
import { verifyStockExport } from '@/lib/erp/costing/export/verify';

const mockBrake = { costing: true, exporting: true };
jest.mock('@/lib/erp/stock-brake', () => ({ ERP_STOCK_WRITES_ACTIVE: true }));
jest.mock('@/lib/erp/posting-brake', () => ({ ERP_POSTING_ACTIVE: true }));
jest.mock('@/lib/erp/costing-brake', () => ({
    get ERP_STOCK_COSTING_ACTIVE() { return mockBrake.costing; },
    get ERP_STOCK_EXPORT_ACTIVE() { return mockBrake.exporting; },
}));
jest.mock('@/lib/storage/av-scan', () => {
    const actual = jest.requireActual('@/lib/storage/av-scan');
    return { __esModule: true, ...actual, scanBuffer: async () => ({ status: 'CLEAN' as const }) };
});
jest.setTimeout(300_000);

const prisma: PrismaClient = prismaTestClient();
const world = ledgerWorld(prisma, 'erpcostrev', { explicitT1: true });
let c: CostingWorld;
let w: StockWarehouse;

beforeAll(async () => {
    await world.setUp();
    c = await costingWorld(prisma, world);
    await c.policy();
});
afterAll(async () => {
    await c?.tearDown();
    await prisma.$disconnect();
    rmSync(mockRoot, { recursive: true, force: true });
});
beforeEach(async () => { w = await c.warehouse(); });

const open = (over: Partial<ErpStockExportInput> = {}) => prepareErpStockExport(c.owner, c.bookId, {
    commandId: stockCommand(), startsOn: sofiaToday(), endsOn: sofiaToday(), warehouseIds: [w.id], auditRef: 'AUDIT-DEMO', clientRef: 'CLIENT-7', requestRef: 'REQ-11', ...over,
});
const built = async (over: Partial<ErpStockExportInput> = {}) => buildErpStockExport(c.owner, (await open(over)).id);
const release = (e: { id: string; version: number; manifestSha256: string | null }) =>
    approveErpStockExport(c.controller, e.id, { expectedVersion: e.version, manifestSha256: e.manifestSha256 as string });

type Part = StockExportKind | 'manifest';
const PARTS: readonly Part[] = ['manifest', ...STOCK_EXPORT_KINDS];
/** What the receiving side holds after it downloaded the set: bytes, and nothing of ours. */
async function downloaded(id: string): Promise<Record<Part, string>> {
    const out: Partial<Record<Part, string>> = {};
    for (const part of PARTS) {
        const { stream } = await readErpStockExportFile(c.controller, id, part);
        const chunks: Uint8Array[] = [];
        for await (const chunk of stream) chunks.push(Buffer.from(chunk));
        out[part] = Buffer.concat(chunks).toString('utf8');
    }
    return out as Record<Part, string>;
}
const filesOf = (set: Record<Part, string>) => Object.fromEntries(STOCK_EXPORT_KINDS.map((kind) => [kind, [set[kind]]]));
/** The receiver's own check, from the bytes alone. */
async function accepted(set: Record<Part, string>) {
    const check = await verifyStockExport(set.manifest, filesOf(set));
    if (!check.ok) throw new Error(`${check.code} ${check.kind ?? ''}`);
    return check.manifest;
}
async function closing(set: Record<Part, string>, sku: string): Promise<string> {
    const header = set.stock.slice(0, set.stock.indexOf('\n')).split(',');
    for await (const cells of readExportFile('stock', [set.stock]).rows) {
        const row = Object.fromEntries(header.map((name, i) => [name, cells[i]]));
        if (row.sku === sku) return `${row.closing_qty}/${row.closing_value}`;
    }
    return 'none';
}

/** Every ERP table this workspace has, so "nothing changed" is of all of it. */
let tables: string[] = [];
async function erpStands(): Promise<Record<string, string>> {
    if (tables.length === 0) {
        tables = (await prisma.$queryRaw<{ t: string }[]>`SELECT table_name AS t FROM information_schema.columns WHERE table_schema = 'public' AND column_name = 'tenantId' AND table_name LIKE 'Erp%' ORDER BY 1`).map((x) => x.t);
    }
    const out: Record<string, string> = {};
    for (const t of tables) {
        const [row] = await prisma.$queryRawUnsafe<{ h: string }[]>(`SELECT md5(COALESCE(string_agg(x::text, '|' ORDER BY x::text), '')) AS h FROM "${t}" x WHERE "tenantId" = $1`, world.T1);
        out[t] = row.h;
    }
    return out;
}
/** What moved in the ledger while something was done. */
async function booked(work: () => Promise<unknown>): Promise<Record<string, number>> {
    const before = await c.ledger();
    await work();
    const after = await c.ledger();
    return Object.fromEntries([...new Set([...Object.keys(before), ...Object.keys(after)])].sort().map((code) => [code, (after[code] ?? 0) - (before[code] ?? 0)]).filter(([, minor]) => minor !== 0));
}
/** The month close's own reading of the stock, which asks no Audit. */
const stockAtClose = () => runInTenantContext(c.owner, async (db) => readCloseSourceInTx(db, await readCloseScopeInTx(db, world.T1, c.bookId, sofiaToday().slice(0, 7)), 'INVENTORY'));

describe('the release gate', () => {
    it('six remain worth 360.00, a count of five is one short, and only an approved correction changes the books', async () => {
        const item = await c.stock.item();
        expect(await booked(async () => {
            await c.received(w, item.id, '10', '60');
            await c.sold(w, item.id, '4');
            await c.run();
        })).toEqual({ '304': 36000, '4019': -60000, '7041': 24000 });
        const first = await built();
        await release(first);

        // The reviewer's side: the file, their own count, and the difference between them. Nothing of ERP is asked or told.
        const before = await erpStands();
        const set = await downloaded(first.id);
        await accepted(set);
        expect(await closing(set, item.sku)).toBe('6/360.00');
        const sampled = 5;
        expect(sampled - Number((await closing(set, item.sku)).split('/')[0])).toBe(-1);
        expect(await erpStands()).toEqual(before);

        // Prepared, the correction changes no value and lets no new figure out.
        const line = { itemId: item.id, binId: w.a1, direction: 'OUT' as const, quantity: '1' };
        expect(await booked(async () => {
            await c.correct({ warehouseId: w.id, reasonCode: 'COUNT_DIFFERENCE', lines: [line] });
            expect(await c.worth(w, item.id)).toBe('6/36000');
            expect(await reasonOf(open({ revisionOf: first.id }))).toBe('ERP_EXPORT_NOT_VALUED');
            await c.run();
        })).toEqual({ '304': -6000, '609': 6000 });
        const second = await built({ revisionOf: first.id });
        await release(second);
        const corrected = await downloaded(second.id);
        expect(await accepted(corrected)).toMatchObject({ revision: 2, changes: { compared_revision: 1, controls: expect.arrayContaining([{ kind: 'stock', control: 'closing_value', before: '360.00', after: '300.00' }]) } });
        expect(await closing(corrected, item.sku)).toBe('5/300.00');
        expect(await downloaded(first.id)).toEqual(set);
    });

    it('a set that is not whole is refused by whoever receives it', async () => {
        const item = await c.stock.item();
        await c.received(w, item.id, '3', '60');
        await c.run();
        const e = await built();
        await release(e);
        const set = await downloaded(e.id);
        await accepted(set);
        const { prices: _left, ...fourFiles } = filesOf(set);
        const listed = JSON.parse(set.manifest) as { files: { kind: string }[] };
        const cases: [string, string, Record<string, string[]>][] = [
            ['a file is missing', set.manifest, fourFiles],
            ['the manifest leaves a file out', JSON.stringify({ ...listed, files: listed.files.filter((f) => f.kind !== 'prices') }), filesOf(set)],
            ['the manifest is cut short', set.manifest.slice(0, -20), filesOf(set)],
            ['a row is missing', set.manifest, { ...filesOf(set), stock: [set.stock.slice(0, set.stock.indexOf('\n') + 1)] }],
            ['a figure was changed', set.manifest, { ...filesOf(set), stock: [set.stock.replace('180.00', '181.00')] }],
        ];
        for (const [what, manifest, files] of cases) expect([what, (await verifyStockExport(manifest, files)).ok]).toEqual([what, false]);
    });
});

describe('the failure: late freight, after the reviewer took the first file, with Audit off', () => {
    it('keeps the first set, explains the second, closes on its own figures, and is asked nothing by the other side', async () => {
        expect(await readHeldModulesById(world.T1)).toEqual(['ERP']);
        const item = await c.stock.item();
        const { lineId } = await c.received(w, item.id, '6', '60');
        await c.run();
        const first = await built();
        await release(first);
        const taken = await downloaded(first.id);
        expect(await closing(taken, item.sku)).toBe('6/360.00');

        // The freight: prepared by one person, it takes its number and changes nothing else until another approves it.
        const held = await erpStands();
        const prepared = await c.prepare({ kind: 'LANDED_COST', causeCode: 'FREIGHT', amount: '30.00', shareBasis: 'VALUE', otherAccount: '6021', lines: [{ targetId: lineId }] });
        const stands = await erpStands();
        expect(Object.keys(stands).filter((t) => stands[t] !== held[t]).sort()).toEqual(['ErpCostAdjustment', 'ErpCostAdjustmentLine', 'ErpCostingState']);
        expect(prepared.adjustmentStatus).toBe('PREPARED');

        // First attempt: a new revision while the freight waits says so rather than repeating the old figure as new.
        const early = await built({ revisionOf: first.id });
        expect(early.changes).toMatchObject({ entries_since: [], controls: [] });
        // Retry: the freight approved and valued. The early one is still open, so it is closed first, never overwritten.
        await approveErpCostAdjustment(c.controller, prepared.id, { expectedVersion: prepared.version, contentHash: prepared.contentHash });
        await c.run();
        expect(await reasonOf(open({ revisionOf: first.id }))).toBe('ERP_EXPORT_OPEN');
        await release(early);
        const second = await built({ revisionOf: early.id });
        await release(second);
        const explained = await accepted(await downloaded(second.id));
        expect(explained).toMatchObject({
            revision: 3,
            changes: { compared_revision: 2, entries_since: [{ effect: 'landed_cost', value_change: '30.00' }], controls: [{ kind: 'stock', control: 'closing_value', before: '360.00', after: '390.00' }] },
        });

        expect(await downloaded(first.id)).toEqual(taken);
        expect(await getErpStockExport(c.owner, first.id)).toMatchObject({ exportStatus: 'APPROVED', manifestSha256: first.manifestSha256, files: first.files });
        // The close reads value entries and the ledger: every figure is whole whether or not anything was exported.
        const month = await stockAtClose();
        expect(month.blockers).toEqual([]);
        expect(month.figures.length).toBeGreaterThan(1);
        expect(month.figures.filter((f) => f.differenceMinor !== '0')).toEqual([]);
    });
});

describe('the recovery', () => {
    it('pauses valuing and export, withdraws the disputed file and keeps its hash, then replaces it once the books agree', async () => {
        const item = await c.stock.item();
        await c.received(w, item.id, '10', '60');
        await c.sold(w, item.id, '4');
        await c.run();
        const disputed = await built();
        const released = await release(disputed);
        const set = await downloaded(disputed.id);

        mockBrake.costing = false;
        mockBrake.exporting = false;
        try {
            // Goods still move. Their value waits, so the month stays open.
            await c.received(w, item.id, '1', '60');
            expect(await reasonOf(c.run())).toBe('ERP_STOCK_COSTING_PAUSED');
            expect(await reasonOf(open({ revisionOf: disputed.id }))).toBe('ERP_STOCK_EXPORT_PAUSED');
            expect((await stockAtClose()).blockers.map((b) => b.code)).toContain('STOCK_NOT_READ');

            const gone = await withdrawErpStockExport(c.controller, disputed.id, { expectedVersion: released.version, closedCode: 'WRONG_AMOUNT' });
            expect(gone).toMatchObject({ exportStatus: 'WITHDRAWN', manifestSha256: disputed.manifestSha256, files: disputed.files });
            expect(await reasonOf(readErpStockExportFile(c.controller, disputed.id, 'stock'))).toBe('ERP_EXPORT_NOT_RELEASED');
            // What the reviewer already holds still checks out against the hash we kept.
            expect((await accepted(set)).export_id).toBe(disputed.exportCode);
        } finally {
            mockBrake.costing = true;
            mockBrake.exporting = true;
        }

        await c.run();
        expect((await stockAtClose()).blockers).toEqual([]);
        const replacement = await built({ revisionOf: disputed.id });
        await release(replacement);
        expect(await accepted(await downloaded(replacement.id))).toMatchObject({
            revision: 2, changes: { compared_revision: 1, compared_manifest_sha256: disputed.manifestSha256, controls: expect.arrayContaining([{ kind: 'stock', control: 'closing_value', before: '360.00', after: '420.00' }]) },
        });
        expect((await getErpStockExport(c.owner, disputed.id)).exportStatus).toBe('WITHDRAWN');
    });
});

describe('the evidence export is no filing', () => {
    it('leaves the tax filings, the e-shop month and their histories as they were, and none of them makes one', async () => {
        const item = await c.stock.item();
        await c.received(w, item.id, '2', '60');
        await c.run();
        const others = async () => {
            const stands = await erpStands();
            return Object.fromEntries(Object.entries(stands).filter(([t]) => /^Erp(Filing|Saft|Outlet|Delivery|Tax)/.test(t)));
        };
        const outlet = await createErpOutlet(c.owner, { outletRef: 'SHOP-1', outletLabel: 'Synthetic shop', shopId: 'RF0000001', alternativeRegimeFrom: `${c.month}-01` });
        const before = await others();
        expect(Object.keys(before).length).toBeGreaterThan(10);
        const e = await built();
        await release(e);
        await downloaded(e.id);
        expect(await others()).toEqual(before);

        // The month an e-shop reports is read by the shop, holds no cost, and leaves no export behind.
        const exported = await prisma.erpStockExport.count({ where: { tenantId: world.T1 } });
        const month = await readErpDeliveryAttribution(c.owner, { outletId: outlet.id, month: c.month });
        expect(month.filed).toBe(false);
        expect(JSON.stringify(month)).not.toMatch(/cost|audit-evidence/i);
        expect(await prisma.erpStockExport.count({ where: { tenantId: world.T1 } })).toBe(exported);
    });

    it('shares no writer, reader or service with a filing', () => {
        const read = (path: string) => readFileSync(join(process.cwd(), path), 'utf8');
        const importsOf = (path: string) => [...read(path).matchAll(/from '([^']+)'/g)].map((m) => m[1]);
        const exporting = ['exports', 'exports-build', 'exports-records', 'exports-rows'].flatMap((f) => importsOf(`src/app-layer/usecases/erp/costing/${f}.ts`));
        expect(exporting.length).toBeGreaterThan(20);
        expect(exporting.filter((from) => /\/(saft|filing|filings|nap|outlets|delivery-outcomes|transport|adapters)(\/|$)/.test(from))).toEqual([]);
        for (const path of ['src/app-layer/usecases/erp/saft/stock-build.ts', 'src/app-layer/usecases/erp/saft/stock-ledger-source.ts', 'src/app-layer/usecases/erp/filing/adapters.ts', 'src/app-layer/usecases/erp/delivery-outcomes.ts']) {
            expect([path, importsOf(path).filter((from) => /costing\/(export|exports)/.test(from))]).toEqual([path, []]);
        }
    });
});
