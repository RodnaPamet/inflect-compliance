/**
 * P27 — ONE WRITER PER AREA OF A COMPANY'S BOOKS (Inflect Business), against the
 * real database: ERP may act only in an area that was changed over, a freeze
 * waits for the acts in progress, a rehearsal sends nothing, a restore stops
 * everything, and the database itself refuses a step taken around the usecases.
 */
import type { PrismaClient } from '@prisma/client';
import { prismaTestClient } from '../helpers/db';
import { ledgerWorld, reasonOf } from '../helpers/erp-ledger-fixture';
import { erpCutoverTables, openErpAreas } from '../helpers/erp-cutover-fixture';
import { runInTenantContext, type PrismaTx } from '@/lib/db-context';
import type { RequestContext } from '@/app-layer/types';
import { placeModuleDispatchHoldInTx } from '@/app-layer/automation/module-dispatch-hold';
import { createErpBook } from '@/app-layer/usecases/erp/books';
import { assertErpEffectsOpenInTx, lockErpEffectsAloneInTx, type ErpEffect } from '@/app-layer/usecases/erp/cutover/authority';

const prisma: PrismaClient = prismaTestClient();
const w = ledgerWorld(prisma, 'erpauth', { explicitT1: true });
let owner: RequestContext;
let bookNo = 0;

const book = async (ctx = owner) => (await createErpBook(ctx, { code: `B${++bookNo}`, entityLabel: 'Company', taxpayerId: '123456789', openingPeriod: '2026-01' })).id;
const act = (bookId: string | null, over: Partial<ErpEffect> = {}, ctx = owner) =>
    runInTenantContext(ctx, (db) => assertErpEffectsOpenInTx(db, ctx, { bookId, domain: 'SALES', act: 'ISSUE', ...over }));
const open = (bookId: string, over: { from?: string; areas?: ['SALES'] } = {}) =>
    openErpAreas(prisma, { tenantId: w.T1, bookId, ownerUserId: w.user.owner, controllerUserId: w.user.controller, ...over }) as Promise<string>;
/** The code a database rule raised, read off its own message. */
const raised = async (p: Promise<unknown>): Promise<string> => {
    try {
        await p;
        return 'accepted';
    } catch (err) {
        return /(ERP_[A-Z_]+):/.exec(String(err))?.[1] ?? String(err).slice(-200);
    }
};

beforeAll(async () => {
    await w.setUp();
    owner = await w.ctxOf(w.T1, 'owner');
});

afterAll(async () => {
    await w.tearDown([
        ...erpCutoverTables(prisma),
        (q) => prisma.erpIssuerRoute.deleteMany(q),
        (q) => prisma.erpRehearsalWorkspace.deleteMany(q),
        (q) => prisma.moduleDispatchHold.deleteMany(q),
    ]);
    await prisma.$disconnect();
});

describe('who may act for a company', () => {
    it('is the former system until the area was changed over, and ERP from its first day', async () => {
        const mine = await book();
        expect(await reasonOf(act(mine))).toBe('ERP_AUTHORITY_EXTERNAL');
        await open(mine, { areas: ['SALES'] });
        await expect(act(mine)).resolves.toEqual({ rehearsal: false });
        // The other areas stay where they were, and another company's too.
        expect(await reasonOf(act(mine, { domain: 'PAYMENTS' }))).toBe('ERP_AUTHORITY_EXTERNAL');
        expect(await reasonOf(act(await book()))).toBe('ERP_AUTHORITY_EXTERNAL');

        const later = await book();
        await open(later, { from: '2099-01-01' });
        expect(await reasonOf(act(later))).toBe('ERP_AUTHORITY_NOT_YET');
    });

    it('waits, when the records are frozen, for the act that is under way', async () => {
        const mine = await book();
        await open(mine);
        const order: string[] = [];
        let started!: () => void;
        const running = new Promise<void>((resolve) => { started = resolve; });
        const issuing = runInTenantContext(owner, async (db) => {
            await assertErpEffectsOpenInTx(db, owner, { bookId: mine, domain: 'SALES', act: 'ISSUE' });
            started();
            await new Promise((resolve) => setTimeout(resolve, 300));
            order.push('issued');
        });
        await running;
        const freezing = runInTenantContext(owner, async (db: PrismaTx) => {
            await lockErpEffectsAloneInTx(db, mine);
            order.push('frozen');
        });
        await Promise.all([issuing, freezing]);
        expect(order).toEqual(['issued', 'frozen']);
    });

    it('sends nothing from a rehearsal, which is said before its first book and never after', async () => {
        expect(await raised(prisma.erpRehearsalWorkspace.create({ data: { tenantId: w.T1, markedByUserId: w.user.owner } }))).toBe('ERP_REHEARSAL_HAS_BOOKS');
        await prisma.erpRehearsalWorkspace.create({ data: { tenantId: w.T2, markedByUserId: w.user.owner2 } });
        const other = await w.ctxOf(w.T2, 'owner2');
        const trial = await book(other);
        await expect(act(trial, {}, other)).resolves.toEqual({ rehearsal: true });
        expect(await reasonOf(act(trial, { act: 'SEND' }, other))).toBe('ERP_REHEARSAL_WORKSPACE');
        expect(await reasonOf(act(null, { domain: 'STOCK', act: 'SEND' }, other))).toBe('ERP_REHEARSAL_WORKSPACE');
        expect(await raised(openErpAreas(prisma, { tenantId: w.T2, bookId: trial, ownerUserId: w.user.owner2, controllerUserId: w.user.owner, tryInRehearsal: true }))).toBe('ERP_REHEARSAL_WORKSPACE');
    });

    it('is nobody after a restore, whatever was changed over', async () => {
        const mine = await book();
        await open(mine);
        const hold = await prisma.$transaction((tx) =>
            placeModuleDispatchHoldInTx(tx, { tenantId: w.T1, module: 'ERP', reason: 'RESTORE', restoredFromAt: new Date(), manifest: {}, now: new Date() }));
        expect(await reasonOf(act(mine))).toBe('MODULE_DISPATCH_HELD');
        expect(await reasonOf(act(null, { domain: 'STOCK' }))).toBe('MODULE_DISPATCH_HELD');
        await prisma.moduleDispatchHold.deleteMany({ where: { id: hold.id } });
        await expect(act(mine)).resolves.toEqual({ rehearsal: false });
    });
});

describe('what the database refuses by itself', () => {
    it('makes an area native only on frozen, signed records and from the cutover day', async () => {
        const mine = await book();
        const day = new Date('2026-01-01T00:00:00Z');
        const at = new Date();
        const plan = await prisma.erpCutover.create({ data: { tenantId: w.T1, bookId: mine, cutoverNo: 1, cutoverDay: day, createKey: `k-${mine}`, createFingerprint: 'f', createdByUserId: w.user.owner } });
        const area = await prisma.erpCutoverDomain.create({ data: { tenantId: w.T1, cutoverId: plan.id, bookId: mine, domain: 'SALES' } });
        const native = (nativeFrom: Date, version = 3) => prisma.erpCutoverDomain.update({ where: { id: area.id }, data: { domainState: 'NATIVE', nativeFrom, nativeByUserId: w.user.owner, nativeAt: at, version } });

        expect(await raised(native(day, 2))).toBe('ERP_CUTOVER_NOT_FROZEN');
        await prisma.erpCutover.update({ where: { id: plan.id }, data: { cutoverStatus: 'FROZEN', frozenByUserId: w.user.controller, frozenAt: at, freezeJson: {}, freezeHash: 'a'.repeat(64), version: 2 } });
        await prisma.erpCutoverDomain.update({ where: { id: area.id }, data: { domainState: 'FROZEN', version: 2 } });
        expect(await raised(native(new Date('2026-02-01T00:00:00Z')))).toBe('ERP_CUTOVER_NOT_FROZEN');
        expect(await raised(native(day))).toBe('ERP_CUTOVER_NOT_SIGNED');
        await prisma.erpCutoverSignature.create({ data: { tenantId: w.T1, cutoverId: plan.id, capacity: 'OWNER', signedHash: 'a'.repeat(64), signedByUserId: w.user.owner } });
        expect(await raised(native(day))).toBe('ERP_CUTOVER_NOT_SIGNED');
        // And ERP is no issuer before that, however the route is written.
        const route = () => prisma.erpIssuerRoute.create({ data: { tenantId: w.T1, bookId: mine, revision: 1, issuer: 'NATIVE_ERP', effectiveFrom: day, createdByUserId: w.user.owner } });
        expect(await raised(route())).toBe('ERP_ROUTE_NEEDS_CUTOVER');
        await prisma.erpCutoverSignature.create({ data: { tenantId: w.T1, cutoverId: plan.id, capacity: 'CONTROLLER', signedHash: 'a'.repeat(64), signedByUserId: w.user.controller } });
        await native(day);
        expect(await raised(route())).toBe('accepted');
    });

    it('takes one step at a time, never backwards, and never rewrites what a record stands on', async () => {
        const mine = await book();
        const id = await open(mine, { areas: ['SALES'] });
        const area = await prisma.erpCutoverDomain.findFirstOrThrow({ where: { cutoverId: id } });
        const change = (data: object) => raised(prisma.erpCutoverDomain.update({ where: { id: area.id }, data }));
        expect(await change({ domainState: 'FROZEN', nativeFrom: null, nativeByUserId: null, nativeAt: null, version: 4 })).toMatch(/^ERP_CUTOVER_(FIXED|STEP)$/);
        expect(await change({ nativeFrom: new Date('2021-01-01'), version: 4 })).toBe('ERP_CUTOVER_FIXED');
        expect(await change({ domain: 'STOCK', version: 4 })).toBe('ERP_CUTOVER_FIXED');
        expect(await change({ domainState: 'RETURNED', returnedByUserId: w.user.owner, returnedAt: new Date(), returnedCode: 'X', version: 5 })).toBe('ERP_CUTOVER_STEP');
        expect(await raised(prisma.erpCutoverSignature.updateMany({ where: { cutoverId: id }, data: { signedByUserId: w.user.clerk } }))).toBe('ERP_CUTOVER_FIXED');
        // One area of a company has one live window.
        await expect(prisma.erpCutoverDomain.create({ data: { tenantId: w.T1, cutoverId: id, bookId: mine, domain: 'SALES' } })).rejects.toThrow();
        await expect(open(mine, { areas: ['SALES'] })).rejects.toThrow();
        // And a cutover is of its own company.
        expect(await raised(prisma.erpCutoverDomain.create({ data: { tenantId: w.T1, cutoverId: id, bookId: await book(), domain: 'STOCK' } }))).toBe('ERP_CUTOVER_CROSS_TENANT');
    });

    it('takes no more rows into a signed set of records', async () => {
        const mine = await book();
        const pack = await prisma.erpMigrationPack.create({ data: { tenantId: w.T1, bookId: mine, packNo: 1, contract: 'inflect-erp-migration/1', sourceLabel: 'Former', sourceExportedAt: new Date(), cutoverDay: new Date('2026-01-01'), sourceCurrency: 'BGN', createKey: `p-${mine}`, createFingerprint: 'f', createdByUserId: w.user.owner } });
        const part = await prisma.erpMigrationPart.create({ data: { tenantId: w.T1, packId: pack.id, bookId: mine, rowKind: 'CUSTOMERS', rowCount: 2, controlJson: {} } });
        const row = (lineNo: number, bookId = mine) => prisma.erpMigrationRow.create({ data: { tenantId: w.T1, partId: part.id, bookId, rowKind: 'CUSTOMERS', lineNo, sourceId: `C${lineNo}`, migrationContent: '{}', rowHash: 'b'.repeat(64) } });
        const first = await row(1);
        expect(first.migrationContent).toBe('{}');
        expect(await raised(row(2, await book()))).toBe('ERP_MIGRATION_CROSS_TENANT');
        await prisma.erpMigrationPack.update({ where: { id: pack.id }, data: { packStatus: 'SIGNED', manifestJson: {}, manifestHash: 'a'.repeat(64), signedByUserId: w.user.owner, signedAt: new Date(), version: 2 } });
        expect(await raised(row(2))).toBe('ERP_MIGRATION_SIGNED');
        expect(await raised(prisma.erpMigrationRow.update({ where: { id: first.id }, data: { rowHash: 'c'.repeat(64), version: 2 } }))).toBe('ERP_CUTOVER_FIXED');
        await prisma.erpMigrationRow.deleteMany({ where: { tenantId: w.T1 } });
        await prisma.erpMigrationPart.deleteMany({ where: { tenantId: w.T1 } });
        await prisma.erpMigrationPack.deleteMany({ where: { tenantId: w.T1 } });
    });
});
