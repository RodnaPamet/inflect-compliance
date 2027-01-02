/**
 * ERP's owner export (#6956) against the real database, contract `inflect-erp-export/2`.
 *
 *   - An Owner takes every record away, page by page, and no page loses or repeats a row
 *     where one sort of record ends and the next begins.
 *   - Payroll, medical, bank and treasury records are in kinds of their own: an Owner whose
 *     membership lacks the key is told which they are and refused each, on the audit trail,
 *     and nothing of them stands in a kind that Owner does get.
 *   - Once the plan has ended ERP is closed, and the export stays open through the exit
 *     window: the Owner can still give themselves the access there and take it back.
 *   - A supplier's bill comes with its file, byte for byte.
 */
import { randomUUID } from 'crypto';
import { NextRequest } from 'next/server';
import { Role, type PrismaClient } from '@prisma/client';

import { prismaTestClient } from '../helpers/db';
import { deleteOrgAuditRowsForOrganizations } from '../helpers/audit-cleanup';
import { openFilingWorld, type FilingWorld } from '../helpers/erp-declaration-world';
import type { RequestContext } from '@/app-layer/types';
import { createErpSupplier } from '@/app-layer/usecases/erp/master-records';
import { SORTS, readErpExportPage } from '@/app-layer/usecases/erp/owner-export';
import { parentsThatFit } from '@/app-layer/usecases/erp/owner-export-rows';
import { captureErpSupplierBill } from '@/app-layer/usecases/erp/supplier-bills';
import { setMembershipRestrictedAccess } from '@/app-layer/usecases/membership-restricted-access';
import { exportModuleRecordsPage, readModuleExportStatus } from '@/app-layer/usecases/module-owner-export';
import { setOrganizationModuleGrantAsPlatform } from '@/app-layer/usecases/org-module-grants';
import { recordModuleBillingEvent, type ModuleBillingEventInput } from '@/app-layer/usecases/module-subscriptions';
import * as exportRoute from '@/app/api/t/[tenantSlug]/admin/module-exports/[moduleId]/route';
import { runInTenantReadContext } from '@/lib/db-context';
import { ERP_EXPORT_KINDS, ERP_EXPORT_NEEDS, type ErpExportKind } from '@/lib/modules/erp/exports';
import type { ModuleExportPage } from '@/lib/modules/export-types';
import { RESTRICTED_PERMISSION_KEYS } from '@/lib/permissions';

const getTenantCtxMock = jest.fn();
jest.mock('@/app-layer/context', () => ({ getTenantCtx: (params: unknown, req: unknown) => getTenantCtxMock(params, req) }));
// The world is built where no plan is needed; from then on ERP is sold.
let mockBillingMode: 'SAAS' | 'SELFHOSTED' = 'SELFHOSTED';
jest.mock('@/lib/billing/billing-mode', () => ({ getBillingMode: () => mockBillingMode }));
jest.mock('@/lib/erp/declarations/brakes', () => require('../helpers/erp-declaration-brakes').mockedBrakes());
jest.mock('@/lib/storage/av-scan', () => ({
    ...jest.requireActual('@/lib/storage/av-scan'),
    scanBuffer: async () => ({ status: 'CLEAN', engine: 'test', durationMs: 1 }),
}));

const prisma: PrismaClient = prismaTestClient();
jest.setTimeout(300_000);

type Row = Record<string, unknown> & { record: string; id: string };
const WITHHELD = Object.entries(ERP_EXPORT_NEEDS).map(([kind, needs]) => ({ kind, needs }));
const OPEN = ERP_EXPORT_KINDS.filter((kind) => !(kind in ERP_EXPORT_NEEDS));
const FILE = Buffer.from('NUMBER: EXP-1 @9900\nTOTAL: 120.00 @9600\n', 'utf8');

let world: FilingWorld;
let orgId: string;
let billId: string;
/** Holds every restricted key. */
let boss: string;
/** An Owner like the other, and holds none. */
let bare: string;

const ctxOf = (userId: string) => world.s.w.shop.ws.ctxOf(userId);
const DAY = 86_400_000;
const T0 = Date.now() - 20 * DAY;
let tick = 0;
const plan = (kind: ModuleBillingEventInput['kind'], more: Partial<ModuleBillingEventInput> = {}, occurredAt = new Date(T0 + ++tick * 60_000)) =>
    recordModuleBillingEvent({ organizationSlug: world.slug, provider: 'SANDBOX', providerEventId: `evt-${randomUUID()}`, occurredAt, offer: 'ERP', kind, ...more });
const refusal = (p: Promise<unknown>) => p.then(() => 'no refusal', (err: { status?: number; details?: { reason?: string } }) => `${err.status} ${err.details?.reason}`);

/** Every row of a kind, as the door hands it out. */
async function taken(userId: string, kind: ErpExportKind): Promise<Row[]> {
    const rows: Row[] = [];
    let cursor: string | null = null;
    do {
        const page = await exportModuleRecordsPage(await ctxOf(userId), 'ERP', kind, cursor);
        rows.push(...(page.rows as Row[]));
        cursor = page.nextCursor;
    } while (cursor !== null);
    return rows;
}

async function get(userId: string, query: string): Promise<Response> {
    getTenantCtxMock.mockResolvedValue(await ctxOf(userId));
    const req = new NextRequest(`http://localhost/api/t/${world.slug}/admin/module-exports/ERP${query}`, { method: 'GET' });
    const handler = exportRoute.GET as unknown as (r: NextRequest, c: { params: Promise<Record<string, string>> }) => Promise<Response>;
    return handler(req, { params: Promise.resolve({ tenantSlug: world.slug, moduleId: 'ERP' }) });
}

beforeAll(async () => {
    world = await openFilingWorld(prisma, 'erp-export', 64, async (s) => {
        boss = await s.w.shop.ws.addMember('boss', Role.OWNER, [...RESTRICTED_PERMISSION_KEYS]);
        return boss;
    });
    orgId = (await prisma.organization.findUniqueOrThrow({ where: { slug: world.slug }, select: { id: true } })).id;
    bare = await world.s.w.shop.ws.addMember('bare', Role.OWNER);
    expect(await plan('ACTIVATED')).toMatchObject({ outcome: 'APPLIED' });
    mockBillingMode = 'SAAS';
    const clerk = await ctxOf(boss);
    const supplier = await createErpSupplier(clerk, { legalName: 'Seller EOOD', countryCode: 'BG' });
    await prisma.erpLateInterestRate.create({ data: { tenantId: world.slug, fromDay: new Date('2026-07-01'), mainRate: '2.15', rateSource: 'https://www.ecb.europa.eu/rates', recordedByUserId: clerk.userId } });
    // One duty anybody with ERP may read of, and one that says somebody was hurt.
    for (const [dutyCode, authorityReference] of [['REGISTER_CHANGE', 'REG-77120'], ['WORK_ACCIDENT', 'ACC-77121']]) {
        await prisma.erpDutyRecord.create({ data: { tenantId: world.slug, bookId: world.s.w.bookId, dutyCode, periodLabel: '2026-03-10', recordNo: 1, dutyState: 'DONE', authorityReference, doneOn: new Date('2026-03-12'), recordedByUserId: clerk.userId, commandId: randomUUID() } });
    }
    billId = (await captureErpSupplierBill(clerk, { bookId: world.s.w.bookId, supplierId: supplier.id, commandId: randomUUID(), mimeType: 'text/plain', bytes: FILE })).bill.id;
});

afterAll(async () => {
    if (world) {
        await prisma.erpDutyRecord.deleteMany({ where: { tenantId: world.slug } });
        await prisma.erpSupplierBill.deleteMany({ where: { tenantId: world.slug } });
        await prisma.fileRecord.deleteMany({ where: { tenantId: world.slug } });
        await prisma.erpSupplier.deleteMany({ where: { tenantId: world.slug } });
        await deleteOrgAuditRowsForOrganizations(prisma, [orgId]);
        await world.close();
    }
    await prisma.$disconnect();
});

describe('while the plan runs', () => {
    it('says what the Owner cannot take away yet, and what access each kind needs', async () => {
        const forBare = await readModuleExportStatus(await ctxOf(bare), 'erp');
        expect(forBare).toMatchObject({ open: true, contract: 'inflect-erp-export/2', kinds: ERP_EXPORT_KINDS, filesKind: 'documents', withheld: WITHHELD, ownAccess: { held: [] } });
        const forBoss = await readModuleExportStatus(await ctxOf(boss), 'erp');
        expect(forBoss).toMatchObject({ open: true, withheld: [], ownAccess: { held: RESTRICTED_PERMISSION_KEYS } });
        // Another Owner holds the bank's and the treasury's, and payroll stays closed to them.
        const forBlind = await readModuleExportStatus(world.s.w.blind, 'erp');
        expect(forBlind.open && forBlind.withheld.map((w) => w.kind)).toEqual(['payroll-payments', 'employment', 'absence', 'payroll', 'payslips', 'declarations', 'sick-pay', 'salary-accounts']);
        expect(forBlind.open && forBlind.withheld[0]).toEqual({ kind: 'payroll-payments', needs: ['erp.payroll_view'] });
    });

    it('hands out every record of every kind, each once', async () => {
        const found: Record<string, number> = {};
        for (const kind of ERP_EXPORT_KINDS) {
            for (const { record, id } of await taken(boss, kind)) {
                expect(id).toEqual(expect.any(String));
                found[`${kind}/${record}`] = (found[`${kind}/${record}`] ?? 0) + 1;
            }
        }
        const mine = { where: { tenantId: world.slug } };
        const employees = { where: { tenantId: world.slug, payeeKind: 'EMPLOYEE' as const } };
        expect(found).toMatchObject({
            'members/member': await prisma.tenantMembership.count(mine),
            'books/book': 1,
            'books/account': await prisma.erpAccount.count(mine),
            'documents/supplier-bill': 1,
            'bank/bank-account': 1,
            'payments/payee': (await prisma.erpPayee.count(mine)) - (await prisma.erpPayee.count(employees)),
            'payroll-payments/payee': await prisma.erpPayee.count(employees),
            'employment/employment': 4,
            'payroll/pay-run': await prisma.erpPayRun.count(mine),
            // The only entry of these books is a pay run's (`erp-owner-export-pay.test.ts`).
            'payroll/journal': await prisma.erpJournal.count(mine),
            'declarations/declaration': 1,
            'books/late-interest-rate': 1,
            'filings/duty-record': 1,
            'absence/duty-record': 1,
        });
        // The amounts to pay are in the two kinds, none in both and none in neither.
        expect((found['payments/payment-obligation'] ?? 0) + (found['payroll-payments/payment-obligation'] ?? 0)).toBe(await prisma.erpPaymentObligation.count(mine));
        expect(found['payroll-payments/payment-obligation']).toBe(4);
    });

    it('loses and repeats nothing between small pages, whichever sort of record a page ends in', async () => {
        const ctx = await ctxOf(boss);
        const scope = { tenantId: world.slug, userId: boss };
        for (const kind of ERP_EXPORT_KINDS) {
            const whole = (await taken(boss, kind)).map((r) => `${r.record}:${r.id}`);
            const small: string[] = [];
            let cursor: string | null = null;
            do {
                const after: string | null = cursor;
                const page: ModuleExportPage = await runInTenantReadContext(ctx, (db) => readErpExportPage(db, scope, kind, after, 3));
                expect(page.rows.length).toBeLessThanOrEqual(3);
                small.push(...(page.rows as Row[]).map((r) => `${r.record}:${r.id}`));
                cursor = page.nextCursor;
                expect((cursor ?? '').length).toBeLessThanOrEqual(64);
            } while (cursor !== null);
            expect([kind, small]).toEqual([kind, whole]);
            expect(whole).toEqual([...new Set(whole)]);
            const order = SORTS[kind].map((s) => s.record);
            expect(whole.map((w) => order.indexOf(w.slice(0, w.indexOf(':'))))).toEqual(whole.map((w) => order.indexOf(w.slice(0, w.indexOf(':')))).sort((a, b) => a - b));
        }
    });

    it('ends a page where the rows under its records reach the limit, one record at least', async () => {
        const journal = await prisma.erpJournal.findFirstOrThrow({ where: { tenantId: world.slug }, select: { id: true, _count: { select: { lines: true } } } });
        const lines = journal._count.lines;
        expect(lines).toBeGreaterThan(1);
        const fit = async (most: number) => runInTenantReadContext(await ctxOf(boss), (db) => parentsThatFit(db, world.slug, 'journal', [journal, journal, journal], most));
        expect([await fit(1), await fit(2 * lines - 1), await fit(2 * lines), await fit(3 * lines)]).toEqual([1, 1, 2, 3]);
    });

    it('refuses a cursor it did not give', async () => {
        for (const cursor of ['nonsense', ':x', 'journal:x']) expect([cursor, await refusal(exportModuleRecordsPage(await ctxOf(boss), 'ERP', 'bank', cursor))]).toEqual([cursor, '400 MODULE_EXPORT_BAD_CURSOR']);
    });

    it('keeps every pay, illness and account out of the kinds that ask for no key', async () => {
        let text = '';
        for (const kind of OPEN) text += JSON.stringify(await taken(bare, kind));
        expect(text.length).toBeGreaterThan(1000);
        expect([text.includes('REG-77120'), text.includes('ACC-77121')]).toEqual([true, false]);
        expect(world.planted.filter((word) => text.includes(word) || text.includes(JSON.stringify(word).slice(1, -1)))).toEqual([]);
        // They are in the export of an Owner who holds the keys, so their absence says something.
        let sealed = '';
        for (const { kind } of WITHHELD) sealed += JSON.stringify(await taken(boss, kind as ErpExportKind));
        for (const word of [world.egn, 'ACC-77121', 'Marzipan', 'ОКОНЬОВСКИ', 'BG80BNBG96611020345678']) expect([word, sealed.includes(word)]).toEqual([word, true]);
    });

    it('refuses each of those kinds to an Owner without the key, and records it', async () => {
        for (const { kind, needs } of WITHHELD) {
            const err = await exportModuleRecordsPage(await ctxOf(bare), 'ERP', kind, null).catch((e: unknown) => e);
            expect(err).toMatchObject({ status: 403, details: { reason: 'MODULE_EXPORT_NEEDS_RESTRICTED_ACCESS', needs } });
        }
        const rows = await prisma.auditLog.findMany({ where: { tenantId: world.slug, userId: bare, action: 'AUTHZ_DENIED' }, select: { detailsJson: true } });
        expect(rows.map((r) => (r.detailsJson as { kind?: string }).kind).sort()).toEqual(WITHHELD.map((w) => w.kind).sort());
        expect(rows[0]!.detailsJson).toMatchObject({ reason: 'MODULE_EXPORT_NEEDS_RESTRICTED_ACCESS', module: 'ERP' });
    });

    it('hands out a bill’s file as it came', async () => {
        const [bill] = await taken(bare, 'documents');
        expect(bill).toMatchObject({ id: billId, storedFile: { fileName: `supplier-bill-${billId}.txt`, byteCount: FILE.length, check: 'CLEAN' } });
        const res = await get(bare, `?file=${billId}`);
        expect(res.status).toBe(200);
        expect(Buffer.from(await res.arrayBuffer()).equals(FILE)).toBe(true);
        expect(res.headers.get('content-disposition')).toContain(`supplier-bill-${billId}.txt`);
        expect((await get(bare, '?file=another')).status).toBe(404);
    });
});

describe('once the plan has ended', () => {
    const own = async () => (await prisma.tenantMembership.findFirstOrThrow({ where: { tenantId: world.slug, userId: bare }, select: { id: true } })).id;
    const set = async (keys: readonly string[]) => setMembershipRestrictedAccess(await ctxOf(bare), await own(), { keys });

    it('ERP is closed, and the Owner still gives themselves the access, takes payroll away and gives it back', async () => {
        expect(await plan('ENDED', { exitWindowDays: 30 })).toMatchObject({ outcome: 'APPLIED' });
        const ctx: RequestContext = await ctxOf(bare);
        expect(ctx.heldModules ?? []).not.toContain('ERP');
        expect(await readModuleExportStatus(ctx, 'erp')).toMatchObject({ open: true, phase: 'ENDED_EXIT_WINDOW', withheld: WITHHELD });
        expect((await taken(bare, 'books')).length).toBeGreaterThan(1);
        expect(await refusal(taken(bare, 'payroll'))).toBe('403 MODULE_EXPORT_NEEDS_RESTRICTED_ACCESS');

        expect(await set(['erp.payroll_view'])).toMatchObject({ changed: true, added: ['erp.payroll_view'] });
        expect((await taken(bare, 'payroll')).some((r) => r.record === 'pay-run')).toBe(true);
        expect(await refusal(taken(bare, 'absence'))).toBe('403 MODULE_EXPORT_NEEDS_RESTRICTED_ACCESS');

        expect(await set([])).toMatchObject({ changed: true, removed: ['erp.payroll_view'] });
        expect(await refusal(taken(bare, 'payroll'))).toBe('403 MODULE_EXPORT_NEEDS_RESTRICTED_ACCESS');
    });

    it('gives nobody the access once the exit window has closed, and takes back what was given', async () => {
        // Bought again, and ended with a window of one day that is long over.
        const bought = Date.now() - 5 * DAY;
        expect(await plan('ACTIVATED', {}, new Date(bought))).toMatchObject({ outcome: 'APPLIED' });
        await set(['erp.payroll_view', 'erp.bank_view']);
        expect(await plan('ENDED', { exitWindowDays: 1 }, new Date(bought + 60_000))).toMatchObject({ outcome: 'APPLIED' });
        const closed = { module: 'ERP', open: false, reason: 'MODULE_EXPORT_WINDOW_CLOSED' };
        expect(await readModuleExportStatus(await ctxOf(bare), 'erp')).toMatchObject({ ...closed, ownAccess: { membershipId: await own(), held: expect.arrayContaining(['erp.payroll_view', 'erp.bank_view']) } });
        expect(await set(['erp.bank_view'])).toMatchObject({ changed: true, removed: ['erp.payroll_view'] });
        // Also where the operator has taken the module from the organization.
        const erp = { organizationSlug: world.slug, module: 'ERP' } as const;
        await setOrganizationModuleGrantAsPlatform({ ...erp, granted: false });
        expect(await readModuleExportStatus(await ctxOf(bare), 'erp')).toMatchObject({ open: false, reason: 'MODULE_EXPORT_NOT_GRANTED', ownAccess: { held: ['erp.bank_view'] } });
        expect(await set([])).toMatchObject({ changed: true, removed: ['erp.bank_view'] });
        expect(await readModuleExportStatus(await ctxOf(bare), 'erp')).toEqual({ module: 'ERP', open: false, reason: 'MODULE_EXPORT_NOT_GRANTED' });
        await setOrganizationModuleGrantAsPlatform({ ...erp, granted: true });
        // Nothing left to take back: the closed line says no more than before.
        expect(await readModuleExportStatus(await ctxOf(bare), 'erp')).toEqual(closed);
        expect(await refusal(set(['erp.payroll_view']))).toBe('409 RESTRICTED_ACCESS_MODULE_NOT_HELD');
    });
});
