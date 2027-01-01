/**
 * P27.3 — WHAT A CUTOVER REFUSES (Inflect Business), against the real database.
 * Each command's refusal is also what the screen's read says, so nothing is
 * offered that would be refused.
 */
import type { PrismaClient } from '@prisma/client';
import { prismaTestClient } from '../helpers/db';
import { CUTOVER_NOW, certificateRow, cutoverCommand, cutoverPath, type CutoverPath } from '../helpers/erp-cutover-path';
import { reasonOf } from '../helpers/erp-ledger-fixture';
import { duringRawRow, rawRows } from '../helpers/erp-raw-rows';
import { stockWorld } from '../helpers/erp-stock-fixture';
import { withSeatsFor } from '../helpers/module-seats';
import type { RequestContext } from '@/app-layer/types';
import { ERP_AREAS, type ErpArea } from '@/lib/erp/cutover/areas';
import type { ErpCutoverCapacity } from '@/lib/erp/cutover/plan';
import { activateErpArea, returnErpArea } from '@/app-layer/usecases/erp/cutover/activation';
import { answerErpCutoverItem, refreshErpCutoverChecklist } from '@/app-layer/usecases/erp/cutover/checklist';
import { abandonErpCutover, abandonErpCutoverArea, closeErpCutover, planErpCutover } from '@/app-layer/usecases/erp/cutover/cutovers';
import { freezeErpCutover, unfreezeErpCutover } from '@/app-layer/usecases/erp/cutover/freeze';
import { signErpCutover } from '@/app-layer/usecases/erp/cutover/signatures';
import { getErpCutover, listErpCutovers } from '@/app-layer/usecases/erp/cutover/views';

const prisma: PrismaClient = prismaTestClient();
let p: CutoverPath;
let T: { tenantId: string };
let stock: Awaited<ReturnType<typeof stockWorld>>;
const hash = 'a'.repeat(64);
const admin = (): RequestContext => ({ ...p.owner, role: 'ADMIN' });

const activate = async (id: string, area: ErpArea, ctx: RequestContext = p.owner, now = CUTOVER_NOW) => activateErpArea(ctx, id, { area, expectedVersion: await p.version(id) }, now);
const giveBack = async (id: string, area: ErpArea, ctx: RequestContext = p.owner) => returnErpArea(ctx, id, { area, returnedCode: 'FIGURES_WRONG', expectedVersion: await p.version(id) }, CUTOVER_NOW);
const abandon = async (id: string, ctx: RequestContext = p.controller) => abandonErpCutover(ctx, id, { abandonCode: 'POSTPONED', expectedVersion: await p.version(id) }, CUTOVER_NOW);
const abandonArea = async (id: string, area: ErpArea) => abandonErpCutoverArea(p.controller, id, { area, abandonCode: 'RECORDS_NOT_READY', expectedVersion: await p.version(id) }, CUTOVER_NOW);
const close = async (id: string) => closeErpCutover(p.controller, id, { expectedVersion: await p.version(id) }, CUTOVER_NOW);
const unfreeze = async (id: string) => unfreezeErpCutover(p.controller, id, { expectedVersion: await p.version(id) });
const signAs = async (id: string, capacity: ErpCutoverCapacity, ctx: RequestContext) => signErpCutover(ctx, id, { capacity, freezeHash: (await p.view(id)).freezeHash ?? hash });
const why = async (id: string, now = CUTOVER_NOW) => Object.fromEntries((await p.view(id, p.owner, now)).blocked.areas.map((b) => [`${b.act}:${b.area}`, b.reason]));
/** Rows that say something for one step and go again. */
const during = <R>(table: string, data: Record<string, unknown>, work: () => Promise<R>): Promise<R> => duringRawRow(prisma, table, { ...T, ...data }, work);
const rehearsal = <R>(work: () => Promise<R>) => during('ErpRehearsalWorkspace', { markedByUserId: p.w.user.owner }, work);

beforeAll(async () => {
    p = await cutoverPath(prisma, 'erpcutno');
    T = { tenantId: p.w.T1 };
    stock = await stockWorld(prisma, p.w);
});
afterAll(async () => {
    await p.tearDown();
    await prisma.$disconnect();
});

it('plans only what can be moved, and answers the same command once', async () => {
    const bookId = await p.book();
    const ask = (over: Record<string, unknown>) => reasonOf(p.plan(bookId, over));
    for (const bad of [{ areas: [] }, { areas: ['SALES', 'SALES'] }, { areas: ['SOMETHING'] }, { formerSystemLabel: '' }, { cutoverDay: '2026-02-30' }]) expect(await ask(bad)).toBe('ERP_FIELD_INVALID');
    expect(await ask({ cutoverDay: '2026-06-02' })).toBe('ERP_CUTOVER_MONTH_START');
    await rehearsal(async () => {
        expect(await ask({})).toBe('ERP_REHEARSAL_WORKSPACE');
        expect((await listErpCutovers(p.clerk, { bookId })).can.plan).toBe(false);
    });
    expect(await reasonOf(p.plan(bookId, {}, { ...p.clerk, apiKeyId: 'key' }))).toBe('ERP_PERSON_REQUIRED');
    expect(await reasonOf(p.plan(bookId, {}, await p.w.ctxOf(p.w.T1, 'reader')))).toBe('ERP_ACCOUNTING_MANAGE_REQUIRED');
    const stranger = await p.w.ctxOf(p.w.T2, 'owner2');
    expect(await reasonOf(p.plan(bookId, {}, stranger))).toBe('status-404');

    const commandId = cutoverCommand();
    const first = await p.plan(bookId, { commandId });
    expect(await p.plan(bookId, { commandId })).toMatchObject({ replayed: true, cutover: { id: first.cutover.id } });
    expect(await ask({ commandId, areas: ['FILINGS'] })).toBe('ERP_CUTOVER_COMMAND_REUSED');
    expect(await ask({ areas: ['SALES', 'STOCK'] })).toBe('ERP_CUTOVER_AREA_TAKEN');
    expect(await listErpCutovers(p.clerk, { bookId })).toMatchObject({ freeAreas: ERP_AREAS.filter((a) => a !== 'SALES'), can: { plan: true } });
    expect(await reasonOf(getErpCutover(stranger, first.cutover.id))).toBe('status-404');
    expect(await reasonOf(planErpCutover(stranger, bookId, { cutoverDay: '2026-06-01', areas: ['STOCK'], withCrm: false, commandId }))).toBe('status-404');

    const old = await p.book();
    await prisma.$transaction(async (tx) => {
        await tx.$executeRaw`SET LOCAL session_replication_role = replica`;
        await tx.erpBook.update({ where: { id: old }, data: { status: 'ARCHIVED' } });
    });
    expect(await reasonOf(p.plan(old))).toBe('ERP_BOOK_ARCHIVED');
}, 60_000);

it('takes an answer only with what proves it, and only while the cutover is planned', async () => {
    const bookId = await p.book();
    await p.prove(bookId);
    const { cutover: { id } } = await p.plan(bookId, { areas: ['SALES', 'FILINGS'] });
    const say = (code: string, input: Parameters<CutoverPath['answer']>[2] = {}, subject = '') => reasonOf(p.answer(id, code, input, subject));
    expect(await say('MIGRATION_ACCEPTED')).toBe('ERP_CUTOVER_ITEM_SYSTEM');
    expect(await say('EFFECTS_SETTLED', { answer: 'OPEN' })).toBe('ERP_CUTOVER_ITEM_SYSTEM');
    expect(await say('PARALLEL_CERTIFIED', { answer: 'NOT_NEEDED' })).toBe('ERP_CUTOVER_ITEM_NEEDED');
    expect(await say('SERVICE_SIGN_OFF', { validUntil: '2026-06-14' }, 'CIT_ANNUAL_RETURN')).toBe('ERP_CUTOVER_SIGN_OFF_SHORT');
    expect(await say('SERVICE_SIGN_OFF', { validUntil: 'soon' }, 'CIT_ANNUAL_RETURN')).toBe('ERP_FIELD_INVALID');
    expect(await say('DEADLINE_OWNER', { ownerUserId: p.w.user.clerk, backupUserId: p.w.user.clerk }, 'CIT_ANNUAL_RETURN')).toBe('ERP_CUTOVER_BACKUP_REQUIRED');
    expect(await say('DEADLINE_OWNER', { ownerUserId: p.w.user.clerk, backupUserId: p.w.user.owner2 }, 'CIT_ANNUAL_RETURN')).toBe('ERP_CUTOVER_NOT_A_MEMBER');
    // Where ERP is bought by the seat, neither of them is somebody who could not open it.
    const both = { ownerUserId: p.w.user.clerk, backupUserId: p.w.user.controller };
    await withSeatsFor(prisma, p.w.T1, 'ERP', [p.w.user.clerk], async () => {
        expect(await say('DEADLINE_OWNER', both, 'CIT_ANNUAL_RETURN')).toBe('ERP_PERSON_WITHOUT_SEAT');
    });
    expect(await say('NUMBERS_CONTINUE')).toBe('ERP_CUTOVER_LAST_NUMBER');
    expect(await say('NUMBERS_CONTINUE', { lastNumber: 10_000_000_000 })).toBe('ERP_CUTOVER_LAST_NUMBER');
    expect(await say('BACKUP_RUNNING', { evidenceReference: '' })).toBe('ERP_FIELD_INVALID');
    expect(await say('BACKUP_RUNNING', { expectedVersion: 9 })).toBe('ERP_STALE_VERSION');
    const reader = await p.w.ctxOf(p.w.T1, 'reader');
    expect(await reasonOf(refreshErpCutoverChecklist(reader, id, CUTOVER_NOW))).toBe('ERP_ACCOUNTING_MANAGE_REQUIRED');
    expect(await reasonOf(answerErpCutoverItem(p.clerk, id, 'no-such-line', { answer: 'DONE', evidenceReference: 'R', expectedVersion: 1 }))).toBe('status-404');

    // An answer closes the line's task; taking it back opens the same one again.
    const line = await p.item(id, 'BACKUP_RUNNING');
    const task = () => prisma.task.findUniqueOrThrow({ where: { id: line.taskId as string }, select: { completedAt: true } });
    const input = { answer: 'DONE', evidenceReference: 'REF-1', expectedVersion: line.version } as const;
    expect((await answerErpCutoverItem(p.clerk, id, line.id, input, CUTOVER_NOW)).replayed).toBe(false);
    expect((await answerErpCutoverItem(p.clerk, id, line.id, input, CUTOVER_NOW)).replayed).toBe(true);
    expect((await task()).completedAt).not.toBeNull();
    expect((await p.answer(id, 'BACKUP_RUNNING', { answer: 'OPEN' })).item).toMatchObject({ itemStatus: 'OPEN', evidenceReference: null, answeredByUserId: null, taskId: line.taskId });
    expect((await task()).completedAt).toBeNull();

    await p.answerAll(id);
    await p.freeze(id);
    expect(await say('BACKUP_RUNNING', { answer: 'OPEN' })).toBe('ERP_CUTOVER_NOT_PLANNED');
    expect(await reasonOf(refreshErpCutoverChecklist(p.clerk, id, CUTOVER_NOW))).toBe('ERP_CUTOVER_NOT_PLANNED');
}, 60_000);

it('counts only records of its own day and a month that compared every area two people vouch for', async () => {
    const { bookId, id } = await p.ready({ areas: ['PAYMENTS', 'STOCK'] }, await p.book());
    const T2 = { ...T, bookId };
    const said = async (code: string) => {
        await refreshErpCutoverChecklist(p.clerk, id, CUTOVER_NOW);
        const line = await p.item(id, code);
        return [line.itemStatus, line.evidenceReference];
    };
    const open = ['OPEN', null];
    const pack = (over: Record<string, unknown>) => ['ErpMigrationPack', {
        ...T2, contract: 'inflect-erp-migration/1', sourceCurrency: 'EUR', packStatus: 'ACCEPTED', manifestHash: hash, signedByUserId: p.w.user.clerk, signedAt: CUTOVER_NOW,
        readingHash: hash, acceptedByUserId: p.w.user.controller, acceptedAt: CUTOVER_NOW, ...over,
    }] as const;
    const month = (over: Parameters<typeof certificateRow>[1]) => ['ErpParallelCertificate', { ...T2, ...certificateRow('123456789', over) }] as const;

    // Records of another first day leave days that are in neither system.
    await rawRows(prisma, [pack({ packNo: 1, cutoverDay: new Date('2026-05-01T00:00:00.000Z') }), pack({ packNo: 2, cutoverDay: new Date('2026-07-01T00:00:00.000Z') })]);
    expect(await said('MIGRATION_ACCEPTED')).toEqual(open);
    const [fits] = await rawRows(prisma, [pack({ packNo: 3 })]);
    expect(await said('MIGRATION_ACCEPTED')).toEqual(['DONE', fits]);

    // A month without stock, one a single person signed, one too old and one nobody here sealed.
    const [, alone] = await rawRows(prisma, [month({ without: ['stock'] }), month({ approvedAlone: true, periodCode: '2026-04' }), month({ periodCode: '2026-02' }), ['ErpParallelCertificate', { ...T2, ...certificateRow('123456789'), certificateSeal: hash }]]);
    expect(await said('PARALLEL_CERTIFIED')).toEqual(open);
    // The one a single person signed counts where this book lets one person approve.
    await during('ErpCloseApproverSetting', { bookId, revision: 1, secondApprover: false }, async () => expect(await said('PARALLEL_CERTIFIED')).toEqual(['DONE', alone]));
    expect(await said('PARALLEL_CERTIFIED')).toEqual(open);
    // A company in the VAT register needs the VAT return compared too, and one that moves no pay needs no payroll.
    const [plain] = await rawRows(prisma, [month({ without: ['payroll', 'vat'], periodCode: '2026-03' })]);
    expect(await said('PARALLEL_CERTIFIED')).toEqual(['DONE', plain]);
    await prisma.erpBook.update({ where: { id: bookId }, data: { vatNumber: 'BG123456789' } });
    expect(await said('PARALLEL_CERTIFIED')).toEqual(open);
}, 60_000);

it('lets a new company say that nothing was compared, and read the records again', async () => {
    const bookId = await p.book();
    const { cutover: { id } } = await p.plan(bookId, { areas: ['PAYMENTS'], formerSystemLabel: null });
    expect((await p.answer(id, 'PARALLEL_CERTIFIED', { answer: 'NOT_NEEDED' })).item).toMatchObject({ itemStatus: 'NOT_NEEDED', systemChecked: false });
    await p.prove(bookId);
    expect((await refreshErpCutoverChecklist(p.clerk, id, CUTOVER_NOW)).open).not.toContain('DRILL:RESTORE');
    expect((await p.item(id, 'PARALLEL_CERTIFIED')).itemStatus).toBe('NOT_NEEDED');
    // Taken back, the line follows the records again.
    await p.answer(id, 'PARALLEL_CERTIFIED', { answer: 'OPEN' });
    await refreshErpCutoverChecklist(p.clerk, id, CUTOVER_NOW);
    expect(await p.item(id, 'PARALLEL_CERTIFIED')).toMatchObject({ itemStatus: 'DONE', systemChecked: true });
}, 60_000);

it('freezes only a finished checklist, and a payment nobody confirmed opens it again', async () => {
    const { id, bookId } = await p.ready({ areas: ['PAYMENTS'] });
    expect(await reasonOf(unfreeze(id))).toBe('ERP_CUTOVER_NOT_FROZEN');
    expect(await reasonOf(p.freeze(id, p.clerk))).toBe('ERP_ACCOUNTING_APPROVE_REQUIRED');
    await during('ErpLostEffect', { bookId, effectKind: 'SALES_DOCUMENT', documentNumber: 7 }, async () => {
        expect(await reasonOf(p.freeze(id))).toBe('ERP_CUTOVER_CHECKLIST_OPEN');
        // The refusal kept what it found.
        expect((await p.view(id)).open).toEqual(['EFFECTS_SETTLED']);
    });
    const at = await p.version(id);
    const frozen = await p.freeze(id);
    expect(frozen.replayed).toBe(false);
    expect(await p.freeze(id)).toMatchObject({ freezeHash: frozen.freezeHash, replayed: true });
    expect(await reasonOf(p.freeze(id, p.owner))).toBe('ERP_STALE_VERSION');
    expect(await reasonOf(unfreezeErpCutover(p.controller, id, { expectedVersion: at }))).toBe('ERP_STALE_VERSION');

    // Taken back, the signatures are spent and the next freeze has its own hash.
    await p.sign(id);
    await unfreeze(id);
    expect(await p.view(id)).toMatchObject({ cutoverStatus: 'PLANNED', freezeHash: null, signatures: [] });
    const again = await freezeErpCutover(p.controller, id, { expectedVersion: await p.version(id) }, new Date(CUTOVER_NOW.getTime() + 60_000));
    expect(again.freezeHash).not.toBe(frozen.freezeHash);
    expect((await p.view(id)).missing).toHaveLength(6);
}, 60_000);

it('takes a signature only from who holds the part, on the records they read', async () => {
    const { id, bookId } = await p.ready({ areas: ['SALES'] });
    expect(await reasonOf(signAs(id, 'OWNER', p.owner))).toBe('ERP_CUTOVER_NOT_FROZEN');
    await p.freeze(id);
    for (const part of ['OWNER', 'CONTROLLER', 'SECURITY_LEAD', 'TREASURY_APPROVER', 'PAYROLL_REVIEWER'] as const) expect(await reasonOf(signAs(id, part, p.clerk))).toBe('ERP_CUTOVER_CAPACITY_NOT_HELD');
    expect(await reasonOf(signAs(id, 'OWNER', admin()))).toBe('ERP_CUTOVER_CAPACITY_NOT_HELD');
    expect(await reasonOf(signAs(id, 'TREASURY_APPROVER', p.owner))).toBe('ERP_CUTOVER_CAPACITY_NOT_NEEDED');
    expect(await reasonOf(signErpCutover(p.owner, id, { capacity: 'OWNER', freezeHash: 'b'.repeat(64) }))).toBe('ERP_CUTOVER_FREEZE_CHANGED');
    expect(await why(id)).toEqual({ 'ACTIVATE:SALES': 'ERP_CUTOVER_NOT_SIGNED' });
    await signAs(id, 'OWNER', p.owner);
    expect((await signAs(id, 'OWNER', p.owner)).replayed).toBe(true);
    expect(await reasonOf(signAs(id, 'OWNER', p.controller))).toBe('ERP_CUTOVER_ALREADY_SIGNED');
    // The owner and the controller are two people, unless the book lets one person do both.
    expect(await reasonOf(signAs(id, 'CONTROLLER', p.owner))).toBe('ERP_CUTOVER_TWO_PEOPLE');
    expect((await p.view(id)).can.sign).toEqual(['ACCOUNTANT', 'OPERATIONS_LEAD', 'SECURITY_LEAD']);
    await during('ErpCloseApproverSetting', { bookId, revision: 1, secondApprover: false, changedByUserId: p.w.user.owner }, async () => {
        await signAs(id, 'CONTROLLER', p.owner);
    });
    const signed = await prisma.auditLog.findMany({ where: { ...T, entityId: id, action: 'ERP_CUTOVER_SIGNED' }, orderBy: { createdAt: 'asc' }, select: { detailsJson: true } });
    expect(signed.map((s) => s.detailsJson)).toEqual([expect.objectContaining({ capacity: 'OWNER', signedAlone: false }), expect.objectContaining({ capacity: 'CONTROLLER', signedAlone: true })]);
    // The setting went off again: one person's two signatures start nothing, by the command or around it.
    for (const part of ['OPERATIONS_LEAD', 'SECURITY_LEAD'] as const) await signAs(id, part, p.owner);
    await signAs(id, 'ACCOUNTANT', p.clerk);
    expect(await why(id)).toEqual({ 'ACTIVATE:SALES': 'ERP_CUTOVER_TWO_PEOPLE' });
    expect(await reasonOf(activate(id, 'SALES'))).toBe('ERP_CUTOVER_TWO_PEOPLE');
    await expect(prisma.erpCutoverDomain.updateMany({
        where: { cutoverId: id, domain: 'SALES' }, data: { domainState: 'NATIVE', nativeFrom: new Date('2026-06-01'), nativeByUserId: p.w.user.owner, nativeAt: CUTOVER_NOW },
    })).rejects.toThrow('ERP_CUTOVER_TWO_PEOPLE');
}, 60_000);

it('asks each part of who signs it', async () => {
    const { id } = await p.ready({ areas: ['SALES'] });
    await p.freeze(id);
    for (const [part, by] of [['OWNER', p.owner], ['CONTROLLER', p.controller]] as const) await signAs(id, part, by);
    // The bookkeeper signs as the accountant.
    expect((await signAs(id, 'ACCOUNTANT', p.clerk)).missing).toEqual(['OPERATIONS_LEAD', 'SECURITY_LEAD']);
}, 60_000);

it('starts an area only on its day, on the signed figures, by the owner', async () => {
    const planned = await p.ready({ areas: ['FILINGS', 'SALES'] });
    expect(await reasonOf(activate(planned.id, 'SALES'))).toBe('ERP_CUTOVER_NOT_FROZEN');
    expect(await reasonOf(activate(planned.id, 'STOCK'))).toBe('ERP_CUTOVER_AREA_NOT_PLANNED');
    await p.freeze(planned.id);
    await p.sign(planned.id);
    const { id, bookId } = planned;
    expect(await reasonOf(activate(id, 'SALES', admin()))).toBe('ERP_CUTOVER_OWNER_ONLY');
    expect(await reasonOf(activateErpArea(p.owner, id, { area: 'SALES', expectedVersion: 1 }, CUTOVER_NOW))).toBe('ERP_STALE_VERSION');
    const both = async (reason: string, now = CUTOVER_NOW) => {
        expect(await why(id, now)).toEqual({ 'ACTIVATE:FILINGS': reason, 'ACTIVATE:SALES': reason });
        expect(await reasonOf(activate(id, 'SALES', p.owner, now))).toBe(reason);
    };
    await both('ERP_CUTOVER_DAY_NOT_COME', new Date('2026-05-31T20:00:00.000Z'));
    await rehearsal(() => both('ERP_REHEARSAL_WORKSPACE'));
    // A proof that ran out stops its own area.
    const late = new Date('2027-01-02T09:00:00.000Z');
    expect(await why(id, late)).toEqual({ 'ACTIVATE:FILINGS': 'ERP_CUTOVER_SIGN_OFF_EXPIRED' });
    expect(await reasonOf(activate(id, 'FILINGS', p.owner, late))).toBe('ERP_CUTOVER_SIGN_OFF_EXPIRED');
    const floor = { bookId, floorNumber: 500, floorCause: 'RESTORE', causeId: 'x' };
    await during('ErpNumberFloor', floor, () => both('ERP_CUTOVER_FIGURES_MOVED'));
    // After a restore nothing starts until the hold is lifted, and the refusal leaves nothing behind.
    await during('ModuleDispatchHold', { module: 'ERP', holdReason: 'RESTORE', manifestJson: '{}' }, async () => {
        expect(await reasonOf(activate(id, 'SALES'))).toBe('MODULE_DISPATCH_HELD');
    });
    expect(await prisma.erpIssuerRoute.count({ where: { bookId } })).toBe(0);

    // Goods sent out during the freeze are no concern of a cutover that leaves the stock where it is.
    const warehouse = await stock.erpWarehouse();
    await rawRows(prisma, [['ErpWarehouseBook', { ...T, warehouseId: warehouse.id, warehouseCode: warehouse.code, bookId, startAfterNumber: 0, openingDay: new Date('2026-06-01'), openingCount: 0, assignedByUserId: p.w.user.owner }]]);
    await during('ErpStockMovement', { movementNumber: 900_002, kind: 'DISPATCH', sourceKind: 'DIRECT', warehouseId: warehouse.id, warehouseCode: warehouse.code, lineCount: 1, commandHash: hash }, async () => {
        expect(await why(id)).toEqual({});
    });

    // Once one area started, each other compares its own part, and one that moved is given up by itself.
    await activate(id, 'FILINGS');
    expect(await reasonOf(unfreeze(id))).toBe('ERP_CUTOVER_ACTIVE');
    expect(await reasonOf(p.freeze(id))).toBe('ERP_CUTOVER_ACTIVE');
    expect(await reasonOf(abandon(id))).toBe('ERP_CUTOVER_ACTIVE');
    expect(await reasonOf(signAs(id, 'OWNER', p.controller))).toBe('ERP_CUTOVER_NOT_FROZEN');
    expect(await reasonOf(close(id))).toBe('ERP_CUTOVER_AREAS_OPEN');
    await during('ErpNumberFloor', floor, async () => {
        expect((await p.view(id)).blocked.areas).toEqual([{ area: 'SALES', act: 'ACTIVATE', reason: 'ERP_CUTOVER_AREA_FIGURES_MOVED' }]);
        expect(await reasonOf(activate(id, 'SALES'))).toBe('ERP_CUTOVER_AREA_FIGURES_MOVED');
    });
    expect(await reasonOf(abandonArea(id, 'FILINGS'))).toBe('ERP_CUTOVER_AREA_NOT_WAITING');
    expect((await p.view(id)).can.abandonArea).toEqual(['SALES']);
    expect((await abandonArea(id, 'SALES')).cutover.cutoverStatus).toBe('ACTIVE');
    expect((await abandonArea(id, 'SALES')).replayed).toBe(true);
    expect((await p.plan(bookId, { areas: ['SALES'], cutoverDay: '2026-07-01' })).cutover.cutoverNo).toBe(2);
    expect(await reasonOf(close(id))).toBe('ERP_CUTOVER_MONTH_NOT_CLOSED');
}, 90_000);

it('keeps stock out until every warehouse is kept in ERP', async () => {
    const { id, bookId } = await p.signed({ areas: ['STOCK'], cutoverDay: '2026-06-10' });
    expect(await why(id)).toEqual({ 'ACTIVATE:STOCK': 'ERP_CUTOVER_STOCK_NOT_OPEN' });
    const outside = await stock.externalWarehouse();
    await rawRows(prisma, [['ErpWarehouseBook', { ...T, warehouseId: outside.id, warehouseCode: outside.code, bookId, startAfterNumber: 0, openingDay: new Date('2026-06-10'), openingCount: 0, assignedByUserId: p.w.user.owner }]]);
    expect(await reasonOf(activate(id, 'STOCK'))).toBe('ERP_CUTOVER_STOCK_NOT_OPEN');
}, 60_000);

it('gives up a plan once, and what is finished stays finished', async () => {
    const { id } = await p.signed({ areas: ['PAYMENTS'] });
    expect(await reasonOf(close(id))).toBe('ERP_CUTOVER_NOT_ACTIVE');
    expect(await reasonOf(giveBack(id, 'PAYMENTS'))).toBe('ERP_CUTOVER_AREA_NOT_NATIVE');
    expect(await reasonOf(abandon(id, p.clerk))).toBe('ERP_ACCOUNTING_APPROVE_REQUIRED');
    expect(await reasonOf(abandonErpCutover(p.controller, id, { abandonCode: 'OTHER' as never, expectedVersion: 1 }))).toBe('ERP_FIELD_INVALID');
    expect((await abandon(id)).cutover).toMatchObject({ cutoverStatus: 'ABANDONED', endedCode: 'POSTPONED' });
    expect((await abandon(id)).replayed).toBe(true);
    for (const act of [abandon(id, p.owner), activate(id, 'PAYMENTS'), p.freeze(id), unfreeze(id), close(id), signErpCutover(p.owner, id, { capacity: 'OWNER', freezeHash: hash })]) expect(await reasonOf(act)).toBe('ERP_CUTOVER_FINISHED');
    expect((await p.view(id)).can).toEqual({ refresh: false, answer: false, freeze: false, unfreeze: false, sign: [], activate: [], return: [], abandon: false, abandonArea: [], close: false });
}, 60_000);

it('keeps an area with ERP once ERP did something outside the company in it', async () => {
    const bookId = await p.book();
    await p.prove(bookId);
    const shed = await stock.erpWarehouse();
    await rawRows(prisma, [['ErpWarehouseBook', { ...T, warehouseId: shed.id, warehouseCode: shed.code, bookId, startAfterNumber: 0, openingDay: new Date('2026-06-01'), openingCount: 0, assignedByUserId: p.w.user.owner }]]);
    const { id } = await p.signed({ areas: ERP_AREAS }, bookId);
    for (const area of ERP_AREAS) await activate(id, area);
    expect(await reasonOf(giveBack(id, 'SALES', admin()))).toBe('ERP_CUTOVER_OWNER_ONLY');
    const { user } = p.w;
    const at = new Date('2026-06-14T10:00:00.000Z');
    const effects: Record<ErpArea, readonly [string, Record<string, unknown>]> = {
        SALES: ['ErpSalesDocument', {
            bookId, kind: 'INVOICE', status: 'ISSUED', number: 121, documentNumber: '0000000121', routedSourceId: 'x', dueDay: at, currency: 'EUR', netMinor: 100, vatMinor: 0, grossMinor: 100,
            paymentChannel: 'BANK_TRANSFER', fiscalTreatment: 'NO_RECEIPT', contentHash: hash, commandHash: hash, taxPointDay: at, issueDay: at, issuedAt: at,
        }],
        PAYMENTS: ['ErpPaymentBatch', {
            bookId, batchKind: 'SUPPLIER', currency: 'EUR', executionDay: at, batchStatus: 'RELEASED', preparedByUserIds: [user.clerk], contentHash: hash, limitId: 'limit', submittedByUserId: user.clerk, submittedAt: at,
            approvedAt: at, approvalExpiresAt: new Date('2026-06-20'), releasedByUserId: user.controller, releasedAt: at,
        }],
        FILINGS: ['ErpFilingObligation', { bookId, service: 'VAT_RETURN', periodLabel: '2026-06', deadline: at, status: 'HANDED_OFF', authorityId: 'x', handedOffAt: at, handedOffByUserId: user.clerk }],
        PAYROLL: ['ErpPayRun', {
            bookId, periodCode: '2026-06', runKind: 'REGULAR', runNumber: 1, sequence: 0, rulesetHash: hash, timeContentHash: hash, inputsHash: hash, resultsHash: hash, peopleCount: 3, isolatedCount: 0, preparedByUserId: user.clerk,
            runStatus: 'APPROVED', submittedAt: at, submittedByUserId: user.clerk, decidedAt: at, decidedByUserId: user.owner, approverEnteredPay: false, isolatedAcknowledged: false, smallGroupAcknowledged: false,
        }],
        STOCK: ['ErpStockMovement', { movementNumber: 900_001, kind: 'DISPATCH', sourceKind: 'DIRECT', warehouseId: shed.id, warehouseCode: shed.code, occurredAt: at, recordedAt: at, lineCount: 1, commandHash: hash }],
    };
    for (const area of ERP_AREAS) {
        await during(effects[area][0], effects[area][1], async () => {
            const view = await p.view(id);
            expect(view.blocked.areas).toEqual([{ area, act: 'RETURN', reason: 'ERP_CUTOVER_LIVE_EFFECTS' }]);
            expect(await reasonOf(giveBack(id, area))).toBe('ERP_CUTOVER_LIVE_EFFECTS');
        });
    }
    // Social insurance is the payroll's filing wherever it was handed off, and goods sent back to a supplier left as well.
    const alsoLive: [ErpArea, string, Record<string, unknown>][] = [
        ['PAYROLL', effects.FILINGS[0], { ...effects.FILINGS[1], service: 'SOCIAL_INSURANCE_DECLARATION' }],
        ['STOCK', effects.STOCK[0], { ...effects.STOCK[1], kind: 'SUPPLIER_RETURN' }],
    ];
    for (const [area, table, row] of alsoLive) {
        await during(table, row, async () => {
            expect((await p.view(id)).blocked.areas).toEqual([{ area, act: 'RETURN', reason: 'ERP_CUTOVER_LIVE_EFFECTS' }]);
            expect(await reasonOf(giveBack(id, area))).toBe('ERP_CUTOVER_LIVE_EFFECTS');
        });
    }
    // An approved return is downloaded and filed at the portal first, and its hand-off is recorded later.
    const said = { submittedByUserId: user.clerk, submittedAt: at, approvedByUserId: user.controller, approvedAt: at };
    const lost = { bookId, holdId: 'hold', happenedOn: at, effectReference: 'gone' };
    const settled = { effectState: 'SETTLED', settledByUserId: user.owner, settledAt: at, evidenceReference: 'E-1' };
    const readFrom: [ErpArea, string, Record<string, unknown>][] = [
        ['FILINGS', 'ErpTaxPackage', { bookId, taxService: 'VAT_RETURN', periodCode: '2026-06', currency: 'EUR', packageStatus: 'APPROVED', rulesetHash: hash, inputHash: hash, manifestHash: hash, packetHash: hash, blockerCount: 0, commandHash: hash, ...said }],
        ['FILINGS', 'ErpFilingPacket', {
            bookId, filingService: 'CIT_ANNUAL_RETURN', datasetKind: 'ANNUAL_RETURN', periodLabel: '2026', packetStatus: 'APPROVED', rulesetHash: hash, sourceHash: hash, contentHash: hash, packetHash: hash, contentJson: '{}', findingsJson: '[]',
            blockerCount: 0, commandHash: hash, preparedByUserId: user.clerk, contributorUserIds: [user.clerk], warningCodes: [], acceptedWarnings: [], ...said,
        }],
        // What a restore lost happened, whether or not somebody settled it.
        ['SALES', 'ErpLostEffect', { ...lost, ...settled, effectKind: 'SALES_DOCUMENT', documentNumber: 7, settledCode: 'SETTLED_OUTSIDE' }],
        ['PAYMENTS', 'ErpLostEffect', { ...lost, effectKind: 'PAYMENT_BATCH' }],
        ['PAYROLL', 'ErpLostEffect', { ...lost, effectKind: 'DECLARATION' }],
    ];
    for (const [area, table, row] of readFrom) {
        await during(table, row, async () => expect([table, area, await reasonOf(giveBack(id, area))]).toEqual([table, area, 'ERP_CUTOVER_LIVE_EFFECTS']));
    }
    const back = async () => (await p.view(id)).can.return;
    await during('ErpLostEffect', { ...lost, ...settled, effectKind: 'PAYMENT_BATCH', settledCode: 'CONFIRMED_ABSENT' }, async () => expect(await back()).toContain('PAYMENTS'));
    // While a restore holds ERP nobody knows yet what the records are missing.
    await during('ModuleDispatchHold', { module: 'ERP', holdReason: 'RESTORE', manifestJson: '{}' }, async () => {
        expect(await reasonOf(giveBack(id, 'PAYMENTS'))).toBe('MODULE_DISPATCH_HELD');
    });
    // The former system's own last days are not ERP's effects.
    await during(effects.SALES[0], { ...effects.SALES[1], issuedAt: new Date('2026-05-31T20:00:00.000Z') }, async () => {
        expect((await p.view(id)).can.return).toContain('SALES');
    });
}, 90_000);
