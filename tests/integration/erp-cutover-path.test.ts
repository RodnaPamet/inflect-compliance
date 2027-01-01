/**
 * P27.3 — A COMPANY MOVES TO ERP (Inflect Business), against the real database:
 * the whole way for all five areas, what ERP may do at each step, what happens
 * to a late entry, the way back, and that GRC and Audit never notice.
 */
import type { PrismaClient } from '@prisma/client';
import { prismaTestClient } from '../helpers/db';
import { CUTOVER_DAY, CUTOVER_NOW, cutoverCommand, cutoverPath, type CutoverPath } from '../helpers/erp-cutover-path';
import { reasonOf } from '../helpers/erp-ledger-fixture';
import { duringRawRow, rawRows } from '../helpers/erp-raw-rows';
import { stockWorld } from '../helpers/erp-stock-fixture';
import { runInTenantContext } from '@/lib/db-context';
import { ERP_AREAS, type ErpArea } from '@/lib/erp/cutover/areas';
import { contractFor } from '@/lib/erp/routing';
import { listAudits } from '@/app-layer/usecases/audit';
import { listControls } from '@/app-layer/usecases/control/queries';
import { listRisks } from '@/app-layer/usecases/risk';
import { closeErpFiscalPeriod, openErpFiscalPeriod } from '@/app-layer/usecases/erp/books';
import { activateErpArea, returnErpArea } from '@/app-layer/usecases/erp/cutover/activation';
import { assertErpEffectsOpenInTx } from '@/app-layer/usecases/erp/cutover/authority';
import { closeErpCutover } from '@/app-layer/usecases/erp/cutover/cutovers';
import { listErpCutovers } from '@/app-layer/usecases/erp/cutover/views';
import { bindErpSource, createErpIssuerRoute, listErpRoutedSources } from '@/app-layer/usecases/erp/routing';

const prisma: PrismaClient = prismaTestClient();
let p: CutoverPath;

const act = (bookId: string, domain: ErpArea) => runInTenantContext(p.owner, (db) => assertErpEffectsOpenInTx(db, p.owner, { bookId, domain, act: 'ISSUE' }));
const activate = async (id: string, area: ErpArea) => activateErpArea(p.owner, id, { area, expectedVersion: await p.version(id) }, CUTOVER_NOW);
const giveBack = async (id: string, area: ErpArea) => returnErpArea(p.owner, id, { area, returnedCode: 'PEOPLE_NOT_READY', expectedVersion: await p.version(id) }, CUTOVER_NOW);
const entry = (bookId: string, sourceRef: string, documentDay: string) => bindErpSource(p.clerk, {
    bookId, eventId: cutoverCommand(), sourceKind: 'MANUAL_ENTRY', sourceRef, sourceRevision: 1, contractVersion: contractFor('MANUAL_ENTRY'), documentDay, currency: 'EUR',
    lines: [{ label: 'Work', netMinor: 10_000, vatRateBp: 2000 }],
});
const audited = async (entityId: string) =>
    (await prisma.auditLog.findMany({ where: { tenantId: p.w.T1, entityId, action: { startsWith: 'ERP_' } }, orderBy: { createdAt: 'asc' }, select: { action: true } })).map((a) => a.action);

/** What the people of GRC and Audit hold and read. */
async function grcReads() {
    const people = await Promise.all((['reader', 'auditor', 'clerk'] as const).map((k) => p.w.ctxOf(p.w.T1, k)));
    return Promise.all(people.map(async (ctx) => ({
        permissions: ctx.permissions, appPermissions: ctx.appPermissions, heldModules: ctx.heldModules,
        audits: (await listAudits(ctx)).map((a) => a.id), controls: (await listControls(ctx)).map((c) => c.id), risks: (await listRisks(ctx)).map((r) => r.id),
    })));
}

beforeAll(async () => {
    p = await cutoverPath(prisma, 'erpcutpath');
});
afterAll(async () => {
    await p.tearDown();
    await prisma.$disconnect();
});

it('moves all five areas, one at a time, and is over when the first month is closed', async () => {
    const T = { tenantId: p.w.T1 };
    await prisma.risk.create({ data: { ...T, title: 'A risk' } });
    await prisma.control.create({ data: { ...T, name: 'A control' } });
    await prisma.audit.create({ data: { ...T, title: 'An audit' } });
    const grc = await grcReads();
    expect(grc[0].risks).toHaveLength(1);

    const bookId = await p.book();
    const stock = await stockWorld(prisma, p.w);
    const shed = await stock.erpWarehouse();
    const { _max: { movementNumber } } = await prisma.erpStockMovement.aggregate({ where: T, _max: { movementNumber: true } });
    await prisma.erpWarehouseBook.create({ data: { ...T, warehouseId: shed.id, warehouseCode: shed.code, bookId, startAfterNumber: movementNumber ?? 0, openingDay: new Date(CUTOVER_DAY), openingCount: 0, assignedByUserId: p.w.user.owner } });
    // Until the cutover another issuer has the sales, and May is over.
    await createErpIssuerRoute(p.controller, bookId, { issuer: 'EXTERNAL_HANDOFF', effectiveFrom: '2026-05-01' });
    const may = await prisma.erpFiscalPeriod.findFirstOrThrow({ where: { bookId, periodCode: '2026-05' } });
    await closeErpFiscalPeriod(p.controller, may.id, { expectedVersion: may.version });
    await openErpFiscalPeriod(p.clerk, bookId, { periodCode: '2026-06' });

    // Planned: every line is there, and an open one is a task of whoever planned it.
    const planned = await p.plan(bookId, { areas: ERP_AREAS, withCrm: true });
    const { id } = planned.cutover;
    expect(planned.open).toEqual(expect.arrayContaining(['MIGRATION_ACCEPTED', 'PARALLEL_CERTIFIED', 'DRILL:RESTORE', 'DRILL:NAP_OUTAGE', 'SERVICE_SIGN_OFF:CIT_ANNUAL_RETURN', 'DEADLINE_OWNER:EMPLOYMENT_REGISTER', 'NUMBERS_CONTINUE', 'CRM_HANDOFF']));
    expect(planned.open).not.toContain('EFFECTS_SETTLED');
    const openTasks = () => prisma.task.count({ where: { ...T, sourceModule: 'ERP', completedAt: null, links: { some: { entityType: 'CUTOVER_ITEM' } } } });
    expect(await openTasks()).toBe(planned.open.length);
    expect((await p.view(id)).can).toMatchObject({ refresh: true, answer: true, freeze: false, sign: [], activate: [], return: [], abandon: true, close: false });
    const now = async () => (await listErpCutovers(p.clerk, { bookId })).areas;
    expect((await listErpCutovers(p.clerk, { bookId })).freeAreas).toEqual([]);
    expect(await now()).toEqual(ERP_AREAS.map((area) => ({ area, state: 'PLANNED', nativeFrom: null, cutoverId: id })));
    // What a line may be answered with is what the answer itself accepts.
    const lines = (await p.view(id)).items;
    const marks = (code: string) => lines.filter((i) => i.itemCode === code).map((i) => [i.system, i.mayBeNotNeeded])[0];
    expect([marks('EFFECTS_SETTLED'), marks('DEADLINE_OWNER'), marks('NUMBERS_CONTINUE')].map((m) => m?.[0])).toEqual([true, false, false]);
    for (const line of lines.filter((i) => i.system)) expect(line.mayBeNotNeeded).toBe(false);
    await p.prove(bookId);
    await p.answerAll(id);
    await p.drain();
    await p.freeze(id);
    expect(await openTasks()).toBe(0);
    expect(await grcReads()).toEqual(grc);

    // Frozen: nobody issues, and each part is signed by whoever holds it.
    for (const area of ERP_AREAS) expect(await reasonOf(act(bookId, area))).toBe('ERP_CUTOVER_FROZEN');
    const frozen = await p.view(id);
    expect(frozen.missing).toEqual(['OWNER', 'CONTROLLER', 'ACCOUNTANT', 'PAYROLL_REVIEWER', 'TREASURY_APPROVER', 'OPERATIONS_LEAD', 'SECURITY_LEAD']);
    expect(frozen.can).toMatchObject({ unfreeze: true, sign: frozen.missing, activate: [], abandon: true });
    expect(frozen.blocked.areas.map((b) => b.reason)).toEqual(ERP_AREAS.map(() => 'ERP_CUTOVER_NOT_SIGNED'));
    expect(frozen.figures).toMatchObject({ numbering: { series: [], floors: [] }, ledger: { posted: 0, last: null }, payroll: { runs: 0, digest: expect.any(String) } });
    await p.sign(id);
    const signed = await p.view(id);
    expect([...signed.can.activate].sort()).toEqual([...ERP_AREAS].sort());
    expect((await p.view(id, p.clerk)).can).toMatchObject({ activate: [], unfreeze: false, sign: [], abandon: false });

    // Started one after the other. Each opens its own area and no other.
    const started: ErpArea[] = [];
    for (const area of ERP_AREAS) {
        expect((await activate(id, area)).replayed).toBe(false);
        started.push(area);
        for (const other of ERP_AREAS) expect(await reasonOf(act(bookId, other))).toBe(started.includes(other) ? 'resolved' : 'ERP_CUTOVER_FROZEN');
    }
    expect((await activate(id, 'SALES')).replayed).toBe(true);
    expect(await now()).toEqual(ERP_AREAS.map((area) => ({ area, state: 'NATIVE', nativeFrom: CUTOVER_DAY, cutoverId: id })));
    expect((await listErpCutovers(p.clerk)).areas).toEqual([]);
    expect(await prisma.erpNumberFloor.findMany({ where: { bookId }, select: { floorNumber: true, floorCause: true, causeId: true } })).toEqual([{ floorNumber: 120, floorCause: 'CUTOVER', causeId: id }]);
    expect((await prisma.erpIssuerRoute.findMany({ where: { bookId }, orderBy: { revision: 'asc' } })).map((r) => [r.issuer, r.effectiveFrom.toISOString().slice(0, 10)])).toEqual([['EXTERNAL_HANDOFF', '2026-05-01'], ['NATIVE_ERP', CUTOVER_DAY]]);
    expect(await grcReads()).toEqual(grc);

    // A sale from before the cutover that arrives late waits for a person; one from after it is ERP's.
    expect(await entry(bookId, 'LATE-1', '2026-05-20')).toMatchObject({ status: 'HELD_FOR_REVIEW', holdCode: 'LATE_PRIOR_PERIOD', issuer: 'EXTERNAL_HANDOFF' });
    expect(await entry(bookId, 'NEW-1', '2026-06-02')).toMatchObject({ status: 'ROUTED', issuer: 'NATIVE_ERP' });
    expect((await listErpRoutedSources(p.owner, { bookId, status: 'HELD_FOR_REVIEW' })).map((s) => s.sourceRef)).toEqual(['LATE-1']);

    // Over once June is closed in ERP.
    const close = async () => closeErpCutover(p.controller, id, { expectedVersion: await p.version(id) }, CUTOVER_NOW);
    expect((await p.view(id)).blocked.close).toBe('ERP_CUTOVER_MONTH_NOT_CLOSED');
    expect(await reasonOf(close())).toBe('ERP_CUTOVER_MONTH_NOT_CLOSED');
    await rawRows(prisma, [['ErpCloseRun', { ...T, bookId, periodCode: '2026-06', currency: 'EUR', closeStatus: 'LOCKED', frozenHash: 'a'.repeat(64), snapshotNo: 1, frozenAt: CUTOVER_NOW, frozenByUserId: p.w.user.owner, startedByUserId: p.w.user.owner, lockedByUserId: p.w.user.controller, lockedAt: CUTOVER_NOW, lockedPeriodVersion: 2 }]]);
    // A sale the former system may have invoiced is still in doubt, and a move is not over with a doubt open.
    const doubt = { ...T, bookId, issuer: 'EXTERNAL_HANDOFF', sourceKind: 'CRM_INVOICE_REQUEST', status: 'HELD_FOR_REVIEW', holdCode: 'EXTERNAL_RESULT_UNRESOLVED', contractVersion: 'crm-invoice-request/1', currency: 'EUR', sourceHash: 'a'.repeat(64) };
    await duringRawRow(prisma, 'ErpRoutedSource', doubt, async () => {
        expect((await p.view(id)).blocked.close).toBe('ERP_CUTOVER_EFFECTS_OPEN');
        expect(await reasonOf(close())).toBe('ERP_CUTOVER_EFFECTS_OPEN');
    });
    expect((await p.view(id)).can.close).toBe(true);
    expect((await close()).cutover).toMatchObject({ cutoverStatus: 'CLOSED', endedCode: 'FIRST_MONTH_CLOSED' });
    expect((await close()).replayed).toBe(true);
    // The areas stay with ERP, and they do not go back from here.
    await expect(act(bookId, 'PAYROLL')).resolves.toEqual({ rehearsal: false });
    expect(await reasonOf(giveBack(id, 'PAYROLL'))).toBe('ERP_CUTOVER_FINISHED');
    expect(await grcReads()).toEqual(grc);
    expect(await audited(id)).toEqual([
        'ERP_CUTOVER_PLANNED', ...(await audited(id)).filter((a) => a === 'ERP_CUTOVER_CHECKLIST_READ'), 'ERP_CUTOVER_FROZEN',
        ...frozen.missing.map(() => 'ERP_CUTOVER_SIGNED'), ...ERP_AREAS.map(() => 'ERP_AREA_ACTIVATED'), 'ERP_CUTOVER_CLOSED',
    ]);
}, 180_000);

it('gives areas back before ERP did anything outside, and they can be planned again', async () => {
    const { id, bookId } = await p.signed({ areas: ['SALES', 'FILINGS'] });
    await activate(id, 'SALES');
    await activate(id, 'FILINGS');
    expect((await p.view(id)).can.return.sort()).toEqual(['FILINGS', 'SALES']);
    expect((await giveBack(id, 'SALES')).cutover.cutoverStatus).toBe('ACTIVE');
    expect(await reasonOf(act(bookId, 'SALES'))).toBe('ERP_AUTHORITY_EXTERNAL');
    // The former issuer goes on from tomorrow, so no day has two.
    const last = await prisma.erpIssuerRoute.findFirstOrThrow({ where: { bookId }, orderBy: { revision: 'desc' } });
    expect([last.issuer, last.effectiveFrom.toISOString().slice(0, 10)]).toEqual(['EXTERNAL_HANDOFF', '2026-06-16']);
    expect((await giveBack(id, 'SALES')).replayed).toBe(true);
    expect((await giveBack(id, 'FILINGS')).cutover).toMatchObject({ cutoverStatus: 'RETURNED', endedCode: 'ALL_AREAS_RETURNED' });
    expect((await p.plan(bookId, { areas: ['SALES', 'FILINGS'], cutoverDay: '2026-07-01' })).cutover).toMatchObject({ cutoverNo: 2, cutoverStatus: 'PLANNED' });
}, 60_000);

it('moves a second area later, while ERP already works in the first', async () => {
    const first = await p.signed({ areas: ['SALES'] });
    await activate(first.id, 'SALES');
    const second = await p.signed({ areas: ['PAYMENTS'], cutoverDay: '2026-06-10' }, first.bookId);
    // ERP's own day goes on between the freeze and the start.
    await openErpFiscalPeriod(p.clerk, first.bookId, { periodCode: '2026-06' });
    await entry(first.bookId, 'DAY-1', '2026-06-12');
    expect((await activate(second.id, 'PAYMENTS')).cutover.cutoverStatus).toBe('ACTIVE');
    await expect(act(first.bookId, 'PAYMENTS')).resolves.toEqual({ rehearsal: false });
}, 60_000);
