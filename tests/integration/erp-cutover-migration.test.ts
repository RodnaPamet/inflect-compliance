/**
 * P27.1 — BRINGING ANOTHER SYSTEM'S RECORDS INTO ERP (Inflect Business),
 * against the real database: two companies of two workspaces, one that kept its
 * books in lev and one in euro, are staged, signed, loaded, approved by a second
 * person and read back. Then each thing that must be refused.
 */
import type { PrismaClient } from '@prisma/client';
import { prismaTestClient } from '../helpers/db';
import { ledgerWorld, reasonOf } from '../helpers/erp-ledger-fixture';
import {
    clearErpTables, ledgerOf, loadKind, migrationCommand, openMigrationBook, openMigrationWarehouse, partOf, postOpening, signPack, smallCompany, sourceRows, stagePack,
    type SourceBooks,
} from '../helpers/erp-migration-fixture';
import { MIGRATION_KINDS } from '@/lib/erp/cutover/migration';
import type { RequestContext } from '@/app-layer/types';
import { draftErpAsset, rejectErpAsset } from '@/app-layer/usecases/erp/assets/assets';
import { approveErpAsset } from '@/app-layer/usecases/erp/assets/capitalize';
import { setErpCloseApproverSetting } from '@/app-layer/usecases/erp/close/approver';
import { approveErpCostAdjustment } from '@/app-layer/usecases/erp/costing/adjustments';
import { createErpBankAccount } from '@/app-layer/usecases/erp/bank-accounts';
import { discardErpJournal } from '@/app-layer/usecases/erp/journals';
import { createErpSupplier } from '@/app-layer/usecases/erp/master-records';
import { decideStockActivation } from '@/app-layer/usecases/erp/stock-activations';
import { acceptErpMigrationPack, readErpMigrationReading } from '@/app-layer/usecases/erp/cutover/migration-accept';
import { loadErpMigrationPart, prepareErpMigrationStockCosts, setAsideErpMigrationRow } from '@/app-layer/usecases/erp/cutover/migration-load';
import {
    createErpMigrationPack, getErpMigrationPack, listErpMigrationPacks, listErpMigrationRows, previewErpMigrationManifest, signErpMigrationPack, stageErpMigrationRows, withdrawErpMigrationPack,
} from '@/app-layer/usecases/erp/cutover/migration-packs';
import { refreshErpMigrationPack } from '@/app-layer/usecases/erp/cutover/migration-refresh';

jest.mock('@/app-layer/usecases/erp/assets/assets', () => {
    const real = jest.requireActual('@/app-layer/usecases/erp/assets/assets');
    return { ...real, draftErpAsset: jest.fn(real.draftErpAsset) };
});

jest.setTimeout(300_000);

const prisma: PrismaClient = prismaTestClient();
const w = ledgerWorld(prisma, 'erpmig', { explicitT1: true });
let owner: RequestContext;
let controller: RequestContext;
let clerk: RequestContext;
let owner2: RequestContext;
let controller2: RequestContext;
let bookNo = 0;

/** A cent of euro for lev, worked out here and not by the code under test. */
const euro = (levMinor: number): number => Math.floor((levMinor * 200_000 + 195_583) / (2 * 195_583));
const newBook = (untilToday = false) => openMigrationBook(owner, `B${++bookNo}`, { untilToday });
const detailsOf = async (p: Promise<unknown>): Promise<Record<string, unknown>> => {
    try { await p; } catch (err) { return (err as { details?: Record<string, unknown> }).details ?? { error: String(err) }; }
    return { reason: 'resolved' };
};
const readingCodes = (parts: ReadonlyArray<{ rowKind: string; differences: ReadonlyArray<{ code: string }> }>) =>
    parts.filter((p) => p.differences.length > 0).map((p) => `${p.rowKind}: ${p.differences.map((d) => d.code).join(' ')}`);

async function approveAssets(ctx: RequestContext, bookId: string) {
    for (const a of await prisma.fixedAsset.findMany({ where: { bookId, assetStatus: 'PENDING_APPROVAL' }, select: { id: true, version: true } })) await approveErpAsset(ctx, bookId, a.id, { expectedVersion: a.version });
}
async function approveStock(ctx: RequestContext, tenantId: string) {
    for (const a of await prisma.erpStockActivation.findMany({ where: { tenantId, status: 'PREPARED' }, select: { id: true, contentHash: true } })) await decideStockActivation(ctx, a.id, { decision: 'APPROVE', contentHash: a.contentHash });
}
async function approveCosts(ctx: RequestContext, bookId: string) {
    for (const a of await prisma.erpCostAdjustment.findMany({ where: { bookId, adjustmentStatus: 'PREPARED' }, select: { id: true, version: true, contentHash: true } })) await approveErpCostAdjustment(ctx, a.id, { expectedVersion: a.version, contentHash: a.contentHash });
}
/** Two customers and a supplier nobody else in the workspace has the name of. */
const masters = (): SourceBooks => {
    const n = bookNo;
    return {
        CUSTOMERS: sourceRows('K', { legalName: `Buyer ${n} one`, countryCode: 'BG' }, { legalName: `Buyer ${n} two`, countryCode: 'BG' }),
        SUPPLIERS: sourceRows('S', { legalName: `Seller ${n}`, countryCode: 'BG', notTheVendor: true }),
    };
};
const two = (amount = '100.00'): SourceBooks => ({
    OPENING_BALANCES: sourceRows('B', { accountCode: '123', side: 'DEBIT', amount }, { accountCode: '101', side: 'CREDIT', amount }),
});

beforeAll(async () => {
    await w.setUp();
    await prisma.tenantMembership.create({ data: { tenantId: w.T2, userId: w.user.controller, role: 'OWNER' } });
    await prisma.tenantMembership.updateMany({ where: { tenantId: { in: w.tenants }, userId: { in: [w.user.owner, w.user.controller, w.user.owner2] } }, data: { restrictedAccess: ['erp.bank_view'] } });
    [owner, controller, clerk, owner2, controller2] = await Promise.all([
        w.ctxOf(w.T1, 'owner'), w.ctxOf(w.T1, 'controller'), w.ctxOf(w.T1, 'clerk'), w.ctxOf(w.T2, 'owner2'), w.ctxOf(w.T2, 'controller'),
    ]);
});

afterAll(async () => {
    await clearErpTables(prisma, w.tenants);
    await w.tearDown([]);
    await prisma.$disconnect();
});

describe('a company that kept its books in lev', () => {
    let bookId: string;
    let packId: string;
    let assetId: string;
    const books = smallCompany();

    beforeAll(async () => {
        bookId = await newBook(true);
        await openMigrationWarehouse(prisma, w.T1, 'W1');
        await createErpBankAccount(owner, bookId, { label: 'Main account', identifierKind: 'IBAN', identifier: 'BG80BNBG96611020345678', currency: 'EUR', ledgerAccountCode: '503' });
        // The bank's own figure is in euro already; everything else is in lev.
        books.BANK_CUTOFFS = sourceRows('C', { identifierKind: 'IBAN', identifier: 'BG80 BNBG 9661 1020 3456 78', accountCode: '503', currency: 'BGN', statementBalance: '5000.55', statementDay: '2025-12-31' });
        packId = await stagePack(owner, bookId, books, { sourceCurrency: 'BGN' });
    });

    it('proves itself in lev before anybody signs it, and names the kinds it does not bring', async () => {
        const p = await previewErpMigrationManifest(owner, packId, { roundingAccountCode: '709' });
        expect(p.findings).toEqual([]);
        expect(p.manifest).toMatchObject({ contract: 'inflect-erp-migration/1', sourceCurrency: 'BGN' });
        expect(JSON.stringify(p.manifest)).toMatch(/LEAVE_BALANCES/);
        // Signing another manifest, or without the account for the cents, is refused.
        expect(await reasonOf(signErpMigrationPack(owner, packId, { expectedVersion: p.version, manifestHash: '0'.repeat(64), roundingAccountCode: '709' }))).toBe('ERP_MIGRATION_MANIFEST_CHANGED');
        expect(await reasonOf(signErpMigrationPack(owner, packId, { expectedVersion: p.version, manifestHash: p.manifestHash }))).toMatch(/ERP_MIGRATION_(MANIFEST_CHANGED|NOT_PROVEN)/);
        expect(await reasonOf(signErpMigrationPack(clerk, packId, { expectedVersion: p.version, manifestHash: p.manifestHash, roundingAccountCode: '709' }))).not.toBe('resolved');
        const signed = await signErpMigrationPack(owner, packId, { expectedVersion: p.version, manifestHash: p.manifestHash, roundingAccountCode: '709' });
        expect(signed.packStatus).toBe('SIGNED');
        expect(await reasonOf(stageErpMigrationRows(owner, packId, { rowKind: 'CUSTOMERS', fromLine: 3, rows: sourceRows('X', { legalName: 'Late', countryCode: 'BG' }) }))).toBe('ERP_MIGRATION_NOT_STAGING');
    });

    it('cannot be accepted while its rows wait', async () => {
        const v = await getErpMigrationPack(controller, packId);
        const d = await detailsOf(acceptErpMigrationPack(controller, packId, { expectedVersion: v.version }));
        expect(d.reason).toBe('ERP_MIGRATION_DIFFERS');
        expect(readingCodes(d.reading as never)).toContainEqual(expect.stringMatching(/^CUSTOMERS: .*ROWS_WAITING/));
        expect((await getErpMigrationPack(controller, packId)).packStatus).toBe('SIGNED');
    });

    it('loads every kind through the module\'s own usecases', async () => {
        for (const kind of MIGRATION_KINDS) {
            if (kind in books) await loadKind(owner, packId, kind);
        }
        const v = await getErpMigrationPack(owner, packId);
        expect(Object.fromEntries(v.parts.map((p) => [p.rowKind, p.partStatus]))).toEqual({
            CUSTOMERS: 'LOADED', SUPPLIERS: 'LOADED', ITEMS: 'LOADED', OPENING_BALANCES: 'LOADING', OPEN_RECEIVABLES: 'LOADING', OPEN_PAYABLES: 'LOADING',
            JOURNAL_LINES: 'LOADED', ASSETS: 'LOADED', BANK_CUTOFFS: 'LOADED', STOCK_LAYERS: 'LOADING',
        });
        expect(await prisma.erpCustomer.count({ where: { tenantId: w.T1 } })).toBe(2);
        expect(await prisma.erpJournal.count({ where: { bookId } })).toBe(1);
        assetId = (await prisma.fixedAsset.findFirstOrThrow({ where: { bookId } })).id;
    });

    it('needs a second person for the opening, the asset and the warehouse', async () => {
        expect(await reasonOf(postOpening(prisma, owner, bookId))).toBe('ERP_JOURNAL_SELF_APPROVAL');
        await postOpening(prisma, controller, bookId);
        await approveAssets(controller, bookId);
        await approveStock(controller, w.T1);
        const v = await refreshErpMigrationPack(owner, packId);
        expect(Object.fromEntries(v.parts.filter((p) => ['OPENING_BALANCES', 'OPEN_PAYABLES', 'ASSETS', 'STOCK_LAYERS'].includes(p.rowKind)).map((p) => [p.rowKind, p.partStatus])))
            .toEqual({ OPENING_BALANCES: 'APPROVED', OPEN_PAYABLES: 'APPROVED', ASSETS: 'APPROVED', STOCK_LAYERS: 'LOADED' });
    });

    it('holds each line at its own euro, and the cents on the account the pack names', async () => {
        const net = await ledgerOf(prisma, w.T1, bookId);
        const expected = {
            '101': -euro(500_000), '123': -euro(278_390), '204': euro(160_003) + euro(79_997), '2414': -(euro(40_001) + euro(19_999)),
            '304': euro(30_010) + euro(19_990), '401': -(euro(77_777) + euro(2_222)), '411': euro(100_001) + euro(33_333) - euro(5_000), '503': euro(500_055),
        };
        const cents = Object.values(expected).reduce((a, b) => a + b, 0);
        const { '709': rounding = 0, ...rest } = net;
        expect(rest).toEqual(expected);
        expect(rounding).toBe(-cents);
        expect(Math.abs(cents)).toBeLessThanOrEqual(10);
        // The rows themselves are still the lev that was signed.
        const rows = await listErpMigrationRows(owner, packId, { rowKind: 'OPEN_RECEIVABLES' });
        expect(rows.rows.map((r) => (r.content as { amount: string }).amount)).toEqual(['1000.01', '333.33', '50.00']);
        expect(rows.rows[0].content).toHaveProperty('dueDay', '2025-12-03');
    });

    it('gives the stock its cost without counting it twice', async () => {
        const before = await ledgerOf(prisma, w.T1, bookId);
        const made = await prepareErpMigrationStockCosts(owner, packId);
        expect(made.prepared).toBe(1);
        expect((await prepareErpMigrationStockCosts(owner, packId)).prepared).toBe(0);
        const [cost] = await prisma.erpCostAdjustment.findMany({ where: { bookId }, include: { lines: true } });
        expect(cost.lines.map((l) => l.amountMinor).sort((a, b) => a - b)).toEqual([euro(19_990), euro(30_010)].sort((a, b) => a - b));
        await approveCosts(controller, bookId);
        expect((await refreshErpMigrationPack(owner, packId)).parts.find((p) => p.rowKind === 'STOCK_LAYERS')?.partStatus).toBe('APPROVED');
        expect(await ledgerOf(prisma, w.T1, bookId)).toEqual(before);
    });

    it('is accepted by somebody other than its signer, once ERP holds what was signed', async () => {
        const reading = await readErpMigrationReading(controller, packId);
        expect(readingCodes(reading.parts)).toEqual([]);
        expect(reading.accepts).toBe(true);
        expect(reading.parts.map((p) => p.rowKind)).toEqual([...MIGRATION_KINDS]);
        const v = await getErpMigrationPack(controller, packId);
        expect(await reasonOf(acceptErpMigrationPack(owner, packId, { expectedVersion: v.version }))).toBe('ERP_MIGRATION_SELF_APPROVAL');
        expect(await prisma.auditLog.count({ where: { tenantId: w.T1, action: 'AUTHZ_DENIED', userId: w.user.owner } })).toBeGreaterThan(0);
        expect(await reasonOf(acceptErpMigrationPack(controller, packId, { expectedVersion: v.version - 1 }))).toBe('ERP_STALE_VERSION');
        const done = await acceptErpMigrationPack(controller, packId, { expectedVersion: v.version });
        expect(done).toMatchObject({ packStatus: 'ACCEPTED', replayed: false });
        expect(await acceptErpMigrationPack(controller, packId, { expectedVersion: v.version })).toMatchObject({ packStatus: 'ACCEPTED', replayed: true });
        const row = await prisma.erpMigrationPack.findUniqueOrThrow({ where: { id: packId } });
        expect(row).toMatchObject({ approvedAlone: false, acceptedByUserId: w.user.controller });
    });

    it('repeats nothing when a kind is loaded again', async () => {
        const count = async () => Promise.all([
            prisma.erpCustomer.count({ where: { tenantId: w.T1 } }), prisma.erpSupplier.count({ where: { tenantId: w.T1 } }), prisma.erpItem.count({ where: { tenantId: w.T1 } }),
            prisma.erpJournal.count({ where: { bookId } }), prisma.fixedAsset.count({ where: { bookId } }), prisma.erpStockActivation.count({ where: { tenantId: w.T1 } }), prisma.erpCostAdjustment.count({ where: { bookId } }),
        ]);
        const before = await count();
        for (const kind of MIGRATION_KINDS) if (kind in books) await reasonOf(loadKind(owner, packId, kind));
        expect(await count()).toEqual(before);
        expect(assetId).toBeTruthy();
    });

    it('is another workspace\'s nowhere', async () => {
        for (const act of [
            () => getErpMigrationPack(owner2, packId), () => listErpMigrationRows(owner2, packId, { rowKind: 'CUSTOMERS' }), () => readErpMigrationReading(owner2, packId),
            () => loadErpMigrationPart(owner2, packId, { rowKind: 'CUSTOMERS' }), () => withdrawErpMigrationPack(owner2, packId, { expectedVersion: 1, withdrawnCode: 'ROWS_WRONG' }), () => listErpMigrationPacks(owner2, bookId),
        ]) expect(await reasonOf(act())).toMatch(/NOT_FOUND|status-404/);
    });
});

describe('a company that kept its books in euro', () => {
    it('comes over with its own figures and no line for cents', async () => {
        const bookId = await openMigrationBook(owner2, 'TWO', { taxpayerId: '987654321' });
        const packId = await stagePack(owner2, bookId, { ...masters(), ...two('250.01') });
        await signPack(owner2, packId);
        for (const kind of ['CUSTOMERS', 'SUPPLIERS', 'OPENING_BALANCES'] as const) await loadKind(owner2, packId, kind);
        await postOpening(prisma, controller2, bookId);
        const v = await refreshErpMigrationPack(controller2, packId);
        expect(await acceptErpMigrationPack(controller2, packId, { expectedVersion: v.version })).toMatchObject({ packStatus: 'ACCEPTED' });
        expect(await ledgerOf(prisma, w.T2, bookId)).toEqual({ '101': -25_001, '123': 25_001 });
        expect(await prisma.erpCustomer.count({ where: { tenantId: w.T2 } })).toBe(2);
    });
});

describe('staging', () => {
    it('answers a repeat with the first pack and the first rows, and refuses the same command for another', async () => {
        const bookId = await newBook();
        const input = { commandId: migrationCommand(), sourceLabel: 'Old', sourceExportedAt: '2026-01-05T08:00:00.000Z', cutoverDay: '2026-01-01', sourceCurrency: 'EUR' };
        const first = await createErpMigrationPack(owner, bookId, input);
        expect(await createErpMigrationPack(owner, bookId, input)).toMatchObject({ id: first.id, replayed: true });
        expect(await reasonOf(createErpMigrationPack(owner, bookId, { ...input, sourceCurrency: 'BGN' }))).toBe('ERP_COMMAND_REUSED');
        const rows = sourceRows('K', { legalName: 'One', countryCode: 'BG' }, { legalName: 'Two', countryCode: 'BG' });
        expect(await stageErpMigrationRows(owner, first.id, { rowKind: 'CUSTOMERS', fromLine: 1, rows })).toMatchObject({ nextLine: 3, replayed: false });
        expect(await stageErpMigrationRows(owner, first.id, { rowKind: 'CUSTOMERS', fromLine: 1, rows })).toMatchObject({ nextLine: 3, replayed: true });
        const other = sourceRows('K', { legalName: 'One', countryCode: 'BG' }, { legalName: 'Changed', countryCode: 'BG' });
        expect(await reasonOf(stageErpMigrationRows(owner, first.id, { rowKind: 'CUSTOMERS', fromLine: 1, rows: other }))).toBe('ERP_MIGRATION_LINES_DIFFER');
        expect(await reasonOf(stageErpMigrationRows(owner, first.id, { rowKind: 'CUSTOMERS', fromLine: 5, rows }))).toBe('ERP_MIGRATION_LINES_GAP');
        expect(await reasonOf(stageErpMigrationRows(owner, first.id, { rowKind: 'CUSTOMERS', fromLine: 3, rows: rows.slice(0, 1) }))).toBe('ERP_MIGRATION_SOURCE_ID_TWICE');
        expect(await reasonOf(stageErpMigrationRows(owner, first.id, { rowKind: 'CUSTOMERS', fromLine: 3, rows: sourceRows('Z', { legalName: 'No country' }) }))).toBe('ERP_MIGRATION_ROWS_UNREADABLE');
        // The kind stays with this pack until it is withdrawn.
        const second = await createErpMigrationPack(owner, bookId, { ...input, commandId: migrationCommand() });
        expect(await reasonOf(stageErpMigrationRows(owner, second.id, { rowKind: 'CUSTOMERS', fromLine: 1, rows }))).toBe('ERP_MIGRATION_KIND_TAKEN');
    });

    it('keeps no markup, and is a person\'s with the right key', async () => {
        const bookId = await newBook();
        const packId = await stagePack(owner, bookId, { CUSTOMERS: sourceRows('K', { legalName: 'Fine <script>x</script><b>name</b>', countryCode: 'BG' }) });
        const { rows } = await listErpMigrationRows(owner, packId, { rowKind: 'CUSTOMERS' });
        expect((rows[0].content as { legalName: string }).legalName).not.toMatch(/[<>]/);
        const reader = await w.ctxOf(w.T1, 'reader');
        expect(await reasonOf(stageErpMigrationRows(reader, packId, { rowKind: 'CUSTOMERS', fromLine: 2, rows: sourceRows('Q', { legalName: 'X', countryCode: 'BG' }) }))).not.toBe('resolved');
        expect(await reasonOf(stageErpMigrationRows({ ...owner, apiKeyId: 'key' }, packId, { rowKind: 'CUSTOMERS', fromLine: 2, rows: sourceRows('Q', { legalName: 'X', countryCode: 'BG' }) }))).not.toBe('resolved');
        const [stored] = await prisma.$queryRaw<Array<{ c: string }>>`SELECT "migrationContent" AS c FROM "ErpMigrationRow" WHERE "partId" IN (SELECT "id" FROM "ErpMigrationPart" WHERE "packId" = ${packId})`;
        expect(stored.c).toMatch(/^v[12]:/);
    });

    it('is refused at signing when its figures do not agree, or it is empty', async () => {
        const bookId = await newBook();
        const empty = await stagePack(owner, bookId, {});
        expect(await detailsOf(signPack(owner, empty))).toMatchObject({ reason: 'ERP_MIGRATION_NOT_PROVEN', findings: [expect.objectContaining({ code: 'ERP_MIGRATION_EMPTY' })] });
        const wrong = smallCompany();
        wrong.OPEN_RECEIVABLES[0].content.amount = '1000.02';
        const packId = await stagePack(owner, bookId, { CUSTOMERS: wrong.CUSTOMERS, OPENING_BALANCES: wrong.OPENING_BALANCES, OPEN_RECEIVABLES: wrong.OPEN_RECEIVABLES });
        const d = await detailsOf(signPack(owner, packId));
        expect((d.findings as Array<{ code: string; accounts?: string[] }>).map((f) => `${f.code} ${f.accounts?.join() ?? ''}`)).toEqual(
            expect.arrayContaining(['ERP_MIGRATION_CONTROL_DIFFERS 411', 'ERP_MIGRATION_CONTROL_DIFFERS 401']));
        expect((await getErpMigrationPack(owner, packId)).packStatus).toBe('STAGING');
    });
});

describe('loading', () => {
    it('goes on from where it stopped, and makes no record twice', async () => {
        const bookId = await newBook();
        const many = sourceRows('M', ...Array.from({ length: 700 }, (_, i) => ({ legalName: `Synthetic firm ${bookNo} ${i}`, countryCode: 'BG' })));
        const packId = await stagePack(owner, bookId, { CUSTOMERS: many });
        await signPack(owner, packId);
        const before = await prisma.erpCustomer.count({ where: { tenantId: w.T1 } });
        const one = await loadErpMigrationPart(owner, packId, { rowKind: 'CUSTOMERS', maxChunks: 1 });
        expect(one).toMatchObject({ more: true, part: { partStatus: 'LOADING', loaded: 250, loadedThrough: 250 } });
        expect(await reasonOf(withdrawErpMigrationPack(owner, packId, { expectedVersion: one.version, withdrawnCode: 'ROWS_WRONG' }))).toBe('ERP_MIGRATION_PART_LOADING');
        // A crash after the records were made and before the rows were marked: the chunk is asked for again.
        await prisma.$transaction(async (db) => {
            await db.$executeRaw`SET LOCAL session_replication_role = 'replica'`;
            await db.$executeRaw`UPDATE "ErpMigrationRow" SET "rowStatus" = 'WAITING', "version" = 1, "targetId" = NULL, "targetType" = NULL WHERE "partId" IN (SELECT "id" FROM "ErpMigrationPart" WHERE "packId" = ${packId}) AND "lineNo" <= 250`;
            await db.$executeRaw`UPDATE "ErpMigrationPart" SET "loadedThrough" = 0 WHERE "packId" = ${packId}`;
        });
        const rest = await loadKind(owner, packId, 'CUSTOMERS');
        expect(rest.part).toMatchObject({ partStatus: 'LOADED', loaded: 700, waiting: 0, held: 0 });
        expect(await prisma.erpCustomer.count({ where: { tenantId: w.T1 } })).toBe(before + 700);
        expect(readingCodes((await readErpMigrationReading(controller, packId)).parts)).toEqual([]);
    });

    it('two people loading one kind at once make each record once', async () => {
        const bookId = await newBook();
        const packId = await stagePack(owner, bookId, { CUSTOMERS: sourceRows('M', ...Array.from({ length: 300 }, (_, i) => ({ legalName: `Twice loaded ${i}`, countryCode: 'BG' }))) });
        await signPack(owner, packId);
        const before = await prisma.erpCustomer.count({ where: { tenantId: w.T1 } });
        await Promise.allSettled([loadKind(owner, packId, 'CUSTOMERS'), loadKind(controller, packId, 'CUSTOMERS')]);
        await loadKind(owner, packId, 'CUSTOMERS');
        expect(await prisma.erpCustomer.count({ where: { tenantId: w.T1 } })).toBe(before + 300);
        expect((await partOf(owner, packId, 'CUSTOMERS')).loaded).toBe(300);
    });

    it('drafts one opening journal, also after a crash that forgot it', async () => {
        const bookId = await newBook();
        const packId = await stagePack(owner, bookId, two());
        await signPack(owner, packId);
        await loadKind(owner, packId, 'OPENING_BALANCES');
        await prisma.$transaction(async (db) => {
            await db.$executeRaw`SET LOCAL session_replication_role = 'replica'`;
            await db.$executeRaw`UPDATE "ErpMigrationPart" SET "partStatus" = 'STAGED', "targetId" = NULL WHERE "packId" = ${packId}`;
        });
        await loadKind(owner, packId, 'OPENING_BALANCES');
        expect(await prisma.erpJournal.count({ where: { bookId } })).toBe(1);
        await postOpening(prisma, controller, bookId);
        expect((await partOf(owner, packId, 'OPENING_BALANCES')).partStatus).toBe('APPROVED');
    });

    it('drafts it again after the first draft was discarded', async () => {
        const bookId = await newBook();
        const packId = await stagePack(owner, bookId, two());
        await signPack(owner, packId);
        await loadKind(owner, packId, 'OPENING_BALANCES');
        const v = await getErpMigrationPack(owner, packId);
        expect(await reasonOf(withdrawErpMigrationPack(controller, packId, { expectedVersion: v.version, withdrawnCode: 'ROWS_WRONG' }))).toMatch(/ERP_MIGRATION_(PART_LOADING|OPENING_WAITS)/);
        const draft = await prisma.erpJournal.findFirstOrThrow({ where: { bookId } });
        await discardErpJournal(owner, draft.id, { expectedVersion: draft.version });
        await loadKind(owner, packId, 'OPENING_BALANCES');
        expect(await prisma.erpJournal.count({ where: { bookId, status: 'DRAFT' } })).toBe(1);
        await postOpening(prisma, controller, bookId);
        expect((await partOf(owner, packId, 'OPENING_BALANCES')).partStatus).toBe('APPROVED');
    });

    it('holds a row it cannot bring under a code, and loads it once the cause is gone', async () => {
        const bookId = await newBook();
        const registration = (n: number) => ({ registrationKind: 'VAT', countryCode: 'BG', registrationNumber: `BG${String(300_000_000 + n)}`, validFrom: '2020-01-01' });
        const packId = await stagePack(owner, bookId, {
            CUSTOMERS: sourceRows('H', { legalName: 'Many numbers', countryCode: 'BG', registrations: [1, 2, 3, 4, 5, 6].map(registration) }, { legalName: 'Plain one', countryCode: 'BG' }),
            BANK_CUTOFFS: sourceRows('C', { identifierKind: 'LOCAL', identifier: 'LOC-77', accountCode: '503', currency: 'EUR', statementBalance: '100.00', statementDay: '2025-12-31' }),
            OPENING_BALANCES: sourceRows('B', { accountCode: '503', side: 'DEBIT', amount: '100.00' }, { accountCode: '101', side: 'CREDIT', amount: '100.00' }),
        });
        await signPack(owner, packId);
        expect((await loadKind(owner, packId, 'CUSTOMERS')).part).toMatchObject({ partStatus: 'LOADING', loaded: 1, held: 1 });
        await loadKind(owner, packId, 'BANK_CUTOFFS');
        const held = await listErpMigrationRows(owner, packId, { rowKind: 'BANK_CUTOFFS', rowStatus: 'HELD' });
        expect(held.rows).toEqual([expect.objectContaining({ lineNo: 1, outcomeCode: 'ERP_MIGRATION_BANK_ACCOUNT_MISSING' })]);
        // Without asking for it, a held row stays held.
        await createErpBankAccount(owner, bookId, { label: 'Local', identifierKind: 'LOCAL', identifier: 'LOC-77', currency: 'EUR', ledgerAccountCode: '503' });
        expect((await loadKind(owner, packId, 'BANK_CUTOFFS')).part?.held).toBe(1);
        expect((await loadErpMigrationPart(owner, packId, { rowKind: 'BANK_CUTOFFS', retryHeld: true })).part).toMatchObject({ partStatus: 'LOADED', loaded: 1, held: 0 });

        const row = (await listErpMigrationRows(owner, packId, { rowKind: 'CUSTOMERS', rowStatus: 'HELD' })).rows[0];
        expect(row.outcomeCode).toBe('ERP_MIGRATION_REGISTRATIONS_MAX');
        expect(readingCodes((await readErpMigrationReading(controller, packId)).parts)).toContainEqual(expect.stringMatching(/^CUSTOMERS: .*ROWS_HELD/));
        expect(await reasonOf(setAsideErpMigrationRow(owner, packId, row.id, { code: 'BECAUSE' }))).not.toBe('resolved');
        expect(await setAsideErpMigrationRow(owner, packId, row.id, { code: 'NOT_NEEDED' })).toMatchObject({ rowStatus: 'SET_ASIDE', replayed: false });
        expect(await setAsideErpMigrationRow(owner, packId, row.id, { code: 'NOT_NEEDED' })).toMatchObject({ rowStatus: 'SET_ASIDE', replayed: true });
        const loadedRow = (await listErpMigrationRows(owner, packId, { rowKind: 'CUSTOMERS', rowStatus: 'LOADED' })).rows[0];
        expect([row.mayBeSetAside, loadedRow.mayBeSetAside]).toEqual([true, false]);
        expect(await reasonOf(setAsideErpMigrationRow(owner, packId, loadedRow.id, { code: 'NOT_NEEDED' }))).toBe('ERP_MIGRATION_ROW_NOT_HELD');
        expect(await partOf(owner, packId, 'CUSTOMERS')).toMatchObject({ partStatus: 'LOADED', loaded: 1, setAside: 1 });
        await loadKind(owner, packId, 'OPENING_BALANCES');
        await postOpening(prisma, controller, bookId);
        const reading = await readErpMigrationReading(controller, packId);
        expect(readingCodes(reading.parts)).toEqual([]);
        expect(reading.accepts).toBe(true);
    });

    it('holds a firm that is a customer already, and takes the person\'s word for which record it is', async () => {
        const bookId = await newBook();
        const firm = { legalName: 'Both sides OOD', countryCode: 'BG', registrations: [{ registrationKind: 'VAT', countryCode: 'BG', registrationNumber: 'BG400000001', validFrom: '2020-01-01' }] };
        const packId = await stagePack(owner, bookId, {
            CUSTOMERS: sourceRows('D', firm), SUPPLIERS: sourceRows('D', { ...firm, paymentTermsDays: 14, notTheVendor: true }),
            OPENING_BALANCES: sourceRows('B', { accountCode: '123', side: 'DEBIT', amount: '10.00' }, { accountCode: '401', side: 'CREDIT', amount: '10.00' }),
            OPEN_PAYABLES: sourceRows('P', { accountCode: '401', side: 'CREDIT', amount: '10.00', partySourceId: 'D1', documentRef: 'X-1', documentDay: '2025-12-02' }),
        });
        await signPack(owner, packId);
        await loadKind(owner, packId, 'CUSTOMERS');
        await loadKind(owner, packId, 'SUPPLIERS');
        const held = (await listErpMigrationRows(owner, packId, { rowKind: 'SUPPLIERS' })).rows[0];
        expect(held).toMatchObject({ rowStatus: 'HELD', outcomeCode: 'ERP_TAX_REGISTRATION_TAKEN' });
        // The debt has nobody to be owed to until that is settled.
        await loadKind(owner, packId, 'OPENING_BALANCES');
        expect((await listErpMigrationRows(owner, packId, { rowKind: 'OPEN_PAYABLES' })).rows[0]).toMatchObject({ rowStatus: 'HELD', outcomeCode: 'ERP_MIGRATION_PARTY_NOT_LOADED' });
        expect(await prisma.erpJournal.count({ where: { bookId } })).toBe(0);
        const supplier = await createErpSupplier(owner, { legalName: firm.legalName, countryCode: 'BG', paymentTermsDays: 14, notTheVendor: true });
        expect(await reasonOf(setAsideErpMigrationRow(owner, packId, held.id, { code: 'ENTERED_BY_HAND', targetId: 'nobody' }))).not.toBe('resolved');
        await setAsideErpMigrationRow(owner, packId, held.id, { code: 'ENTERED_BY_HAND', targetId: supplier.id });
        await loadErpMigrationPart(owner, packId, { rowKind: 'OPENING_BALANCES', retryHeld: true });
        await postOpening(prisma, controller, bookId);
        expect(readingCodes((await readErpMigrationReading(controller, packId)).parts)).toEqual([]);
        expect(await prisma.erpOpenItem.findFirstOrThrow({ where: { bookId } })).toMatchObject({ supplierId: supplier.id });
    });

    it('knows a firm of the workspace\'s other company by its number, and asks a person when only the name agrees', async () => {
        const numbered = { legalName: 'Shared firm AD', countryCode: 'BG', registrations: [{ registrationKind: 'VAT', countryCode: 'BG', registrationNumber: 'BG400000009', validFrom: '2020-01-01' }] };
        const rows = () => ({ CUSTOMERS: sourceRows('E', numbered, { legalName: 'Named the same OOD', countryCode: 'BG' }) });
        const first = await stagePack(owner, await newBook(), rows());
        const second = await stagePack(owner, await newBook(), rows());
        for (const id of [first, second]) {
            await signPack(owner, id);
            await loadKind(owner, id, 'CUSTOMERS');
        }
        const [a, b] = await Promise.all([first, second].map(async (id) => (await listErpMigrationRows(owner, id, { rowKind: 'CUSTOMERS' })).rows));
        expect(a.map((r) => r.rowStatus)).toEqual(['LOADED', 'LOADED']);
        expect(b.map((r) => [r.rowStatus, r.targetId === a[0].targetId])).toEqual([['LOADED', true], ['HELD', false]]);
    });

    it('sees an asset that was given up, and does not accept the pack over it', async () => {
        const bookId = await newBook();
        const c = smallCompany();
        const packId = await stagePack(owner, bookId, {
            ASSETS: c.ASSETS,
            OPENING_BALANCES: sourceRows('B', { accountCode: '204', side: 'DEBIT', amount: '2400.00' }, { accountCode: '2414', side: 'CREDIT', amount: '600.00' }, { accountCode: '101', side: 'CREDIT', amount: '1800.00' }),
        });
        await signPack(owner, packId);
        await loadKind(owner, packId, 'ASSETS');
        await loadKind(owner, packId, 'OPENING_BALANCES');
        await postOpening(prisma, controller, bookId);
        const row = (await listErpMigrationRows(owner, packId, { rowKind: 'ASSETS' })).rows[0];
        expect(row.mayBeSetAside).toBe(false);
        expect(await reasonOf(setAsideErpMigrationRow(owner, packId, row.id, { code: 'ENTERED_BY_HAND' }))).toBe('ERP_MIGRATION_ASSET_STANDS');
        const asset = await prisma.fixedAsset.findFirstOrThrow({ where: { bookId } });
        await rejectErpAsset(controller, bookId, asset.id, { expectedVersion: asset.version, closedCode: 'WRONG_AMOUNT' });
        expect((await listErpMigrationRows(owner, packId, { rowKind: 'ASSETS' })).rows[0].mayBeSetAside).toBe(true);
        expect(readingCodes((await readErpMigrationReading(controller, packId)).parts)).toContainEqual(expect.stringMatching(/^ASSETS: /));
        await setAsideErpMigrationRow(owner, packId, row.id, { code: 'ENTERED_BY_HAND' });
        const reading = await readErpMigrationReading(controller, packId);
        expect(readingCodes(reading.parts)).toEqual([]);
        // Nothing was brought, and the opening still holds the asset's money: no match, and a person says so.
        expect(reading.parts.find((p) => p.rowKind === 'ASSETS')).toMatchObject({ state: 'ALL_SET_ASIDE', loaded: 0, setAsideValue: { amounts: { 204: '2400.00', 2414: '-600.00' }, inOpening: true } });
        const accept = (confirmed?: Array<{ rowKind: 'ASSETS'; setAside: number }>) => acceptErpMigrationPack(controller, packId, { expectedVersion: reading.version, ...(confirmed ? { confirmed } : {}) });
        expect(await reasonOf(accept())).toBe('ERP_MIGRATION_SET_ASIDE_UNCONFIRMED');
        expect(await reasonOf(accept([{ rowKind: 'ASSETS', setAside: 2 }]))).toBe('ERP_MIGRATION_SET_ASIDE_UNCONFIRMED');
        const done = await accept([{ rowKind: 'ASSETS', setAside: 1 }]);
        expect(done).toMatchObject({ packStatus: 'ACCEPTED', readingJson: { confirmed: [{ rowKind: 'ASSETS', setAside: 1 }] } });
    });

    it('holds assets and a bank balance brought later to the opening that is posted already', async () => {
        const bookId = await newBook();
        const c = smallCompany();
        const first = await stagePack(owner, bookId, { OPENING_BALANCES: sourceRows('B', { accountCode: '204', side: 'DEBIT', amount: '2400.00' }, { accountCode: '503', side: 'DEBIT', amount: '100.00' }, { accountCode: '101', side: 'CREDIT', amount: '2500.00' }) });
        await signPack(owner, first);
        await loadKind(owner, first, 'OPENING_BALANCES');
        await postOpening(prisma, controller, bookId);
        const bank = { ...c.BANK_CUTOFFS[0], content: { ...c.BANK_CUTOFFS[0].content, statementBalance: '100.00', statementDay: '2026-01-05' } };
        const later = await stagePack(owner, bookId, { ASSETS: c.ASSETS, BANK_CUTOFFS: [bank] });
        const { findings } = await previewErpMigrationManifest(owner, later, {});
        expect(findings).toEqual([
            { code: 'ERP_MIGRATION_BANK_DAY', rowKind: 'BANK_CUTOFFS', count: 1, lines: [1], day: '2025-12-31' },
            { code: 'ERP_MIGRATION_ASSET_VALUE_DIFFERS', rowKind: 'ASSETS', accounts: ['2414'], amounts: { euroOpening: '0.00', euroAssets: '-600.00', euroDifference: '-600.00' } },
        ]);
    });
});

describe('acceptance reads what ERP holds, not what was loaded', () => {
    async function ready(make: () => SourceBooks) {
        const bookId = await newBook();
        const books = make();
        const packId = await stagePack(owner, bookId, books);
        await signPack(owner, packId);
        for (const kind of MIGRATION_KINDS) if (kind in books) await loadKind(owner, packId, kind);
        if (books.OPENING_BALANCES) await postOpening(prisma, controller, bookId);
        return { bookId, packId };
    }

    it('refuses a journal that changed, a record that went and a staged row that was altered, and keeps the reading', async () => {
        const { bookId, packId } = await ready(() => ({ ...masters(), ...two() }));
        expect(readingCodes((await readErpMigrationReading(controller, packId)).parts)).toEqual([]);
        const tamper = (sql: string, ...args: unknown[]) => prisma.$transaction(async (db) => {
            await db.$executeRaw`SET LOCAL session_replication_role = 'replica'`;
            await db.$executeRawUnsafe(sql, ...args);
        });
        await tamper(`UPDATE "ErpJournalLine" SET "debitMinor" = "debitMinor" - CASE WHEN "debitMinor" > 0 THEN 1 ELSE 0 END WHERE "journalId" IN (SELECT "id" FROM "ErpJournal" WHERE "bookId" = $1)`, bookId);
        const v = await getErpMigrationPack(controller, packId);
        const d = await detailsOf(acceptErpMigrationPack(controller, packId, { expectedVersion: v.version }));
        expect(d.reason).toBe('ERP_MIGRATION_DIFFERS');
        expect(readingCodes(d.reading as never)).toEqual(['OPENING_BALANCES: AMOUNT_DIFFERS']);
        await tamper(`UPDATE "ErpJournalLine" SET "debitMinor" = "debitMinor" + CASE WHEN "debitMinor" > 0 THEN 1 ELSE 0 END WHERE "journalId" IN (SELECT "id" FROM "ErpJournal" WHERE "bookId" = $1)`, bookId);
        await tamper(`DELETE FROM "ErpMigrationRow" WHERE "partId" IN (SELECT "id" FROM "ErpMigrationPart" WHERE "packId" = $1) AND "sourceId" = 'K2'`, packId);
        expect(readingCodes((await readErpMigrationReading(controller, packId)).parts)).toEqual([expect.stringMatching(/^CUSTOMERS: /)]);
        const refused = await prisma.auditLog.findFirstOrThrow({ where: { tenantId: w.T1, action: 'ERP_MIGRATION_ACCEPT_REFUSED', entityId: packId } });
        expect(JSON.stringify(refused.detailsJson)).toMatch(/OPENING_BALANCES/);
        expect(JSON.stringify(refused.detailsJson)).not.toMatch(/100\.00|10000|9999/);
    });

    it('lets one person decide alone only when the company says so, and marks it for good', async () => {
        const { bookId, packId } = await ready(() => two());
        const v = await getErpMigrationPack(owner, packId);
        expect(await reasonOf(acceptErpMigrationPack(owner, packId, { expectedVersion: v.version }))).toBe('ERP_MIGRATION_SELF_APPROVAL');
        await setErpCloseApproverSetting(owner, { bookId, secondApprover: false, expectedRevision: 0 } as Parameters<typeof setErpCloseApproverSetting>[1]);
        await acceptErpMigrationPack(owner, packId, { expectedVersion: v.version });
        expect(await prisma.erpMigrationPack.findUniqueOrThrow({ where: { id: packId } })).toMatchObject({ approvedAlone: true, packStatus: 'ACCEPTED' });
    });

    it('lets a pack be withdrawn before its records stand, and the next one bring the same kind', async () => {
        const bookId = await newBook();
        const packId = await stagePack(owner, bookId, two());
        const signed = await signPack(owner, packId);
        expect(await reasonOf(withdrawErpMigrationPack(clerk, packId, { expectedVersion: signed.version, withdrawnCode: 'ROWS_WRONG' }))).not.toBe('resolved');
        await withdrawErpMigrationPack(owner, packId, { expectedVersion: signed.version, withdrawnCode: 'ROWS_WRONG' });
        expect(await reasonOf(loadErpMigrationPart(owner, packId, { rowKind: 'OPENING_BALANCES' }))).toBe('ERP_MIGRATION_NOT_SIGNED');
        const next = await stagePack(owner, bookId, two('70.00'));
        await signPack(owner, next);
        await loadKind(owner, next, 'OPENING_BALANCES');
        await postOpening(prisma, controller, bookId);
        expect(readingCodes((await readErpMigrationReading(controller, next)).parts)).toEqual([]);
        expect(await listErpMigrationPacks(owner, bookId)).toMatchObject({ items: [{ packStatus: 'SIGNED' }, { packStatus: 'WITHDRAWN' }], truncated: false });
    });

    it('says when the list of packs was cut', async () => {
        const bookId = await newBook();
        await stagePack(owner, bookId, two());
        const first = await prisma.erpMigrationPack.findFirstOrThrow({
            where: { bookId }, select: { tenantId: true, bookId: true, contract: true, sourceLabel: true, sourceExportedAt: true, cutoverDay: true, sourceCurrency: true, createFingerprint: true, createdByUserId: true },
        });
        await prisma.erpMigrationPack.createMany({ data: Array.from({ length: 50 }, (_, i) => ({ ...first, packNo: i + 2, createKey: `${bookId}-${i}` })) });
        const list = await listErpMigrationPacks(owner, bookId);
        expect([list.items.length, list.items[0].packNo, list.items[49].packNo, list.truncated]).toEqual([50, 51, 2, true]);
    });
});

describe('a pack given up while its assets load', () => {
    const real = jest.requireActual<{ draftErpAsset: typeof draftErpAsset }>('@/app-layer/usecases/erp/assets/assets').draftErpAsset;
    const twoAssets = () => { const [a] = smallCompany().ASSETS; return { ASSETS: [a, { ...a, sourceId: 'A2' }] }; };
    const withdraw = async (packId: string) => reasonOf(withdrawErpMigrationPack(owner, packId, { expectedVersion: (await getErpMigrationPack(owner, packId)).version, withdrawnCode: 'ROWS_WRONG' }));

    it('is refused once one is in ERP, though no row says so yet', async () => {
        const bookId = await newBook();
        const packId = await stagePack(owner, bookId, twoAssets(), { sourceCurrency: 'BGN' });
        await signPack(owner, packId);
        let said = '';
        jest.mocked(draftErpAsset).mockImplementationOnce(async (...args) => { const made = await real(...args); said = await withdraw(packId); return made; });
        await loadKind(owner, packId, 'ASSETS');
        expect(said).toBe('ERP_MIGRATION_ASSET_STANDS');
        expect(await prisma.fixedAsset.count({ where: { bookId } })).toBe(2);
        expect((await partOf(owner, packId, 'ASSETS')).partStatus).toBe('LOADED');
    });

    it('stops the load when it came first, and leaves no asset the next pack would bring again', async () => {
        const bookId = await newBook();
        const packId = await stagePack(owner, bookId, twoAssets(), { sourceCurrency: 'BGN' });
        await signPack(owner, packId);
        let said = '';
        jest.mocked(draftErpAsset).mockImplementationOnce(async (...args) => { said = await withdraw(packId); return real(...args); });
        expect(await reasonOf(loadErpMigrationPart(owner, packId, { rowKind: 'ASSETS' }))).toBe('ERP_MIGRATION_NOT_SIGNED');
        expect(said).toBe('resolved');
        expect(await prisma.fixedAsset.count({ where: { bookId } })).toBe(0);
    });
});

describe('a large opening', () => {
    it('brings 1,500 open items in one journal, in reasonable time', async () => {
        const bookId = await newBook();
        const items = Array.from({ length: 1_500 }, (_, i) => ({ accountCode: '411', side: 'DEBIT', amount: `${100 + i}.${String(i % 100).padStart(2, '0')}`, partySourceId: 'K1', documentRef: `F-${i + 1}`, documentDay: '2025-12-01', dueDay: '2025-12-31' }));
        const totalMinor = items.reduce((a, it) => a + Number(it.amount.replace('.', '')), 0);
        const total = `${Math.floor(totalMinor / 100)}.${String(totalMinor % 100).padStart(2, '0')}`;
        const packId = await stagePack(owner, bookId, {
            CUSTOMERS: masters().CUSTOMERS, OPEN_RECEIVABLES: sourceRows('R', ...items),
            OPENING_BALANCES: sourceRows('B', { accountCode: '411', side: 'DEBIT', amount: total }, { accountCode: '101', side: 'CREDIT', amount: total }),
        }, { sourceCurrency: 'BGN' });
        await signPack(owner, packId, { roundingAccountCode: '709' });
        await loadKind(owner, packId, 'CUSTOMERS');
        const started = Date.now();
        await loadKind(owner, packId, 'OPENING_BALANCES');
        const drafted = Date.now();
        await postOpening(prisma, controller, bookId);
        const posted = Date.now();
        await refreshErpMigrationPack(controller, packId);
        const reading = await readErpMigrationReading(controller, packId);
        expect(readingCodes(reading.parts)).toEqual([]);
        const receivable = items.reduce((a, it) => a + euro(Number(it.amount.replace('.', ''))), 0);
        const net = await ledgerOf(prisma, w.T1, bookId);
        expect(net['411']).toBe(receivable);
        expect(net['709'] ?? 0).toBe(euro(totalMinor) - receivable);
        expect(await prisma.erpOpenItem.count({ where: { bookId } })).toBe(1_500);
        expect({ draft: drafted - started, post: posted - drafted }).toEqual({ draft: expect.any(Number), post: expect.any(Number) });
        expect(posted - started).toBeLessThan(90_000);
    });
});

describe('what a set of records offers is what its commands take', () => {
    /** The same person without one accounting key. */
    const without = (ctx: RequestContext, key: 'accounting_manage' | 'accounting_approve'): RequestContext =>
        ({ ...ctx, appPermissions: { ...ctx.appPermissions, erp_accounting: { ...ctx.appPermissions.erp_accounting, [key]: false } } });

    it('for whoever only approves: read and sign, never stage or take back a signed one', async () => {
        const bookId = await newBook();
        const packId = await stagePack(owner, bookId, masters());
        const approver = without(controller, 'accounting_manage');
        expect((await getErpMigrationPack(approver, packId)).can).toMatchObject({
            stage: false, sign: true, load: false, accept: false, withdraw: false, read: true, refresh: false, readRows: false, stageKinds: [], loadKinds: [], setAsideKinds: [],
        });
        const p = await previewErpMigrationManifest(approver, packId);
        const signed = await signErpMigrationPack(approver, packId, { expectedVersion: p.version, manifestHash: p.manifestHash });
        expect(signed.can).toMatchObject({ sign: false, withdraw: false, accept: false, refresh: true });
        expect(await reasonOf(withdrawErpMigrationPack(approver, packId, { expectedVersion: signed.version, withdrawnCode: 'SOURCE_CHANGED' }))).not.toBe('resolved');
        expect((await getErpMigrationPack(owner, packId)).can).toMatchObject({ withdraw: true, load: true });
    });

    it('by kind: the rows somebody may bring, load and leave out', async () => {
        const bookId = await newBook();
        const packId = await stagePack(owner, bookId, { ...masters(), ...two() });
        const staging = (await getErpMigrationPack(owner, packId)).can;
        // The owner holds the bank key here and not the payroll one.
        expect(staging.stageKinds).toContain('BANK_CUTOFFS');
        expect(staging.stageKinds).not.toContain('PAYROLL_YTD');
        expect(await reasonOf(stageErpMigrationRows(owner, packId, { rowKind: 'PAYROLL_YTD', fromLine: 1, rows: [{ sourceId: 'P1', content: {} }] }))).toBe('ERP_PAYROLL_VIEW_REQUIRED');
        expect(staging).toMatchObject({ loadKinds: [], setAsideKinds: [], stateStockCosts: false });
        await signPack(owner, packId);
        expect((await getErpMigrationPack(owner, packId)).can).toMatchObject({ stageKinds: [], loadKinds: ['CUSTOMERS', 'SUPPLIERS', 'OPENING_BALANCES'] });
        const after = await loadKind(owner, packId, 'CUSTOMERS');
        expect(after.can.loadKinds).toEqual(['SUPPLIERS', 'OPENING_BALANCES']);
        expect(after.can.setAsideKinds).not.toContain('OPENING_BALANCES');
        expect(after.can.setAsideKinds).not.toContain('PAYROLL_YTD');
    });

    it('tells its signer that another person accepts it, unless the company lets one person do both', async () => {
        const bookId = await newBook();
        const packId = await stagePack(owner, bookId, masters());
        const signed = await signPack(owner, packId);
        expect(signed).toMatchObject({ acceptNeedsAnother: true, can: { accept: false } });
        expect(await reasonOf(acceptErpMigrationPack(owner, packId, { expectedVersion: signed.version }))).toBe('ERP_MIGRATION_SELF_APPROVAL');
        expect(await getErpMigrationPack(controller, packId)).toMatchObject({ acceptNeedsAnother: false, can: { accept: true } });
        await setErpCloseApproverSetting(owner, { bookId, secondApprover: false, expectedRevision: 0 });
        expect(await getErpMigrationPack(owner, packId)).toMatchObject({ acceptNeedsAnother: false, can: { accept: true } });
    });
});
