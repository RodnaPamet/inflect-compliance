/**
 * P27.3 — TWO THINGS AT ONCE (Inflect Business), against the real database: an
 * act that is halfway when the records are frozen, two people starting the same
 * area, and an area taken back while ERP issues in it. One area, one writer.
 */
import type { PrismaClient } from '@prisma/client';
import { prismaTestClient } from '../helpers/db';
import { CUTOVER_NOW, cutoverPath, type CutoverPath } from '../helpers/erp-cutover-path';
import { openErpAreas } from '../helpers/erp-cutover-fixture';
import { reasonOf } from '../helpers/erp-ledger-fixture';
import { rawRows } from '../helpers/erp-raw-rows';
import { runInTenantContext, type PrismaTx } from '@/lib/db-context';
import type { ErpArea } from '@/lib/erp/cutover/areas';
import { createErpBook } from '@/app-layer/usecases/erp/books';
import { activateErpArea, returnErpArea } from '@/app-layer/usecases/erp/cutover/activation';
import { assertErpEffectsOpenInTx } from '@/app-layer/usecases/erp/cutover/authority';
import { freezeErpCutover } from '@/app-layer/usecases/erp/cutover/freeze';
import { markErpRehearsal } from '@/app-layer/usecases/erp/cutover/rehearsal';

const prisma: PrismaClient = prismaTestClient();
let p: CutoverPath;
const hash = 'a'.repeat(64);

/** An act of ERP that asked, was let through, and is not finished until `finish`. */
async function halfway(bookId: string, domain: ErpArea, last: (db: PrismaTx) => Promise<unknown> = async () => undefined) {
    let finish: () => void = () => undefined;
    let asked: () => void = () => undefined;
    const started = new Promise<void>((r) => { asked = r; });
    const gate = new Promise<void>((r) => { finish = r; });
    const done = runInTenantContext(p.owner, async (db) => {
        await assertErpEffectsOpenInTx(db, p.owner, { bookId, domain, act: 'ISSUE' });
        asked();
        await gate;
        await last(db);
    }, { timeout: 30_000 });
    await Promise.race([started, done]);
    return { finish, done };
}
/** Until this many transactions of this database wait for an advisory lock. */
async function untilWaiting(count: number): Promise<void> {
    for (let i = 0; i < 200; i += 1) {
        const [row] = await prisma.$queryRaw<{ n: number }[]>`
            SELECT count(*)::int AS n FROM pg_locks WHERE locktype = 'advisory' AND NOT granted AND database = (SELECT oid FROM pg_database WHERE datname = current_database())`;
        if (row.n >= count) return;
        await new Promise((r) => { setTimeout(r, 25); });
    }
    throw new Error('Nothing waited.');
}
const act = (bookId: string, domain: ErpArea) => runInTenantContext(p.owner, (db) => assertErpEffectsOpenInTx(db, p.owner, { bookId, domain, act: 'ISSUE' }), { timeout: 30_000 });
/** A book whose sales are ERP's already, with a cutover of its payments ready to freeze. */
async function sellingBook(): Promise<{ id: string; bookId: string }> {
    const bookId = await p.book();
    await openErpAreas(prisma, { tenantId: p.w.T1, bookId, ownerUserId: p.w.user.owner, controllerUserId: p.w.user.controller, areas: ['SALES'] });
    await p.prove(bookId);
    return p.ready({ areas: ['PAYMENTS'] }, bookId);
}
const start = (id: string, area: ErpArea, expectedVersion: number) => activateErpArea(p.owner, id, { area, expectedVersion }, CUTOVER_NOW);

beforeAll(async () => {
    p = await cutoverPath(prisma, 'erpcutrace');
});
afterAll(async () => {
    await p.tearDown();
    await prisma.$disconnect();
});

it('a freeze waits for what is halfway, counts it, and lets nothing new through', async () => {
    const { id, bookId } = await sellingBook();
    const issuing = await halfway(bookId, 'SALES', (db) => db.erpNumberFloor.create({ data: { tenantId: p.w.T1, bookId, floorNumber: 77, floorCause: 'RESTORE', causeId: 'x' } }));
    const freezing = p.freeze(id);
    await untilWaiting(1);
    expect((await prisma.erpCutover.findUniqueOrThrow({ where: { id } })).cutoverStatus).toBe('PLANNED');
    // Asked after the freeze was, so it is answered after it.
    const next = reasonOf(act(bookId, 'PAYMENTS'));
    await untilWaiting(2);
    issuing.finish();
    await issuing.done;
    expect((await freezing).replayed).toBe(false);
    expect(await next).toBe('ERP_CUTOVER_FROZEN');
    expect((await p.view(id)).figures?.numbering).toMatchObject({ floors: [expect.objectContaining({ floorNumber: 77 })] });
}, 60_000);

it('a freeze that finds something without an answer is taken back and says so', async () => {
    const { id, bookId } = await sellingBook();
    const issuing = await halfway(bookId, 'SALES');
    const freezing = reasonOf(p.freeze(id));
    await untilWaiting(1);
    await rawRows(prisma, [['ErpLostEffect', { id: `lost-${id}`, tenantId: p.w.T1, bookId, effectKind: 'SALES_DOCUMENT', documentNumber: 7 }]]);
    issuing.finish();
    await issuing.done;
    expect(await freezing).toBe('ERP_CUTOVER_FREEZE_TAKEN_BACK');
    const view = await p.view(id);
    expect(view).toMatchObject({ cutoverStatus: 'PLANNED', freezeHash: null, frozenAt: null, open: ['EFFECTS_SETTLED'], areas: [{ domain: 'PAYMENTS', domainState: 'PLANNED' }] });
    expect((await p.item(id, 'EFFECTS_SETTLED')).taskId).not.toBeNull();
    expect(await prisma.auditLog.count({ where: { tenantId: p.w.T1, entityId: id, action: 'ERP_CUTOVER_FREEZE_REFUSED' } })).toBe(1);
    expect(await reasonOf(act(bookId, 'PAYMENTS'))).toBe('ERP_AUTHORITY_EXTERNAL');
    await prisma.erpLostEffect.deleteMany({ where: { id: `lost-${id}` } });
    expect((await p.freeze(id)).freezeHash).toHaveLength(64);
}, 60_000);

it('two freezes at once leave one freeze', async () => {
    const { id } = await p.ready({ areas: ['PAYMENTS'] });
    const expectedVersion = await p.version(id);
    const answers = await Promise.all([p.controller, p.owner].map((ctx) => reasonOf(freezeErpCutover(ctx, id, { expectedVersion }, CUTOVER_NOW))));
    expect(answers.sort()).toEqual(['ERP_STALE_VERSION', 'resolved']);
    expect(await p.view(id)).toMatchObject({ cutoverStatus: 'FROZEN', freezeHash: expect.any(String), missing: expect.arrayContaining(['OWNER', 'CONTROLLER']) });
}, 60_000);

it('a freeze that stopped halfway is finished by freezing again, and starts nothing meanwhile', async () => {
    const { id, bookId } = await p.ready({ areas: ['PAYMENTS'] });
    const { version } = await prisma.erpCutover.findUniqueOrThrow({ where: { id } });
    await prisma.erpCutover.update({ where: { id }, data: { cutoverStatus: 'FROZEN', frozenAt: CUTOVER_NOW, frozenByUserId: p.w.user.controller, version: version + 1 } });
    await prisma.erpCutoverDomain.updateMany({ where: { cutoverId: id }, data: { domainState: 'FROZEN', version: 2 } });
    expect((await p.view(id)).can).toMatchObject({ freeze: true, unfreeze: true, sign: [], activate: [] });
    expect(await reasonOf(start(id, 'PAYMENTS', version + 1))).toBe('ERP_CUTOVER_NOT_FROZEN');
    expect(await reasonOf(act(bookId, 'PAYMENTS'))).toBe('ERP_CUTOVER_FROZEN');
    expect((await p.freeze(id)).replayed).toBe(false);
    expect((await p.view(id)).can.sign).toContain('OWNER');
}, 60_000);

it('two activations at once start an area once', async () => {
    const { id, bookId } = await p.signed({ areas: ['SALES', 'PAYMENTS'] });
    const version = await p.version(id);
    const same = await Promise.all([start(id, 'SALES', version), start(id, 'SALES', version)]);
    expect(same.map((s) => s.replayed).sort()).toEqual([false, true]);
    expect([await prisma.erpIssuerRoute.count({ where: { bookId } }), await prisma.erpNumberFloor.count({ where: { bookId } })]).toEqual([1, 1]);
    expect(await prisma.auditLog.count({ where: { tenantId: p.w.T1, entityId: id, action: 'ERP_AREA_ACTIVATED' } })).toBe(1);

    // Two areas from the same screen: the second has to look again first.
    const other = await p.signed({ areas: ['SALES', 'PAYMENTS'] });
    const at = await p.version(other.id);
    const answers = await Promise.all((['SALES', 'PAYMENTS'] as const).map((area) => reasonOf(start(other.id, area, at))));
    expect(answers.sort()).toEqual(['ERP_STALE_VERSION', 'resolved']);
    expect((await p.view(other.id)).areas.map((a) => a.domainState).sort()).toEqual(['FROZEN', 'NATIVE']);
}, 90_000);

it('two plans at once take an area once', async () => {
    const bookId = await p.book();
    const answers = await Promise.all([p.clerk, p.controller].map((ctx) => reasonOf(p.plan(bookId, {}, ctx))));
    expect(answers.sort()).toEqual(['ERP_CUTOVER_AREA_TAKEN', 'resolved']);
}, 60_000);

it('taking an area back waits for what ERP is issuing, and then stays with ERP', async () => {
    const { id, bookId } = await p.signed({ areas: ['PAYMENTS'] });
    await start(id, 'PAYMENTS', await p.version(id));
    const paying = await halfway(bookId, 'PAYMENTS');
    const back = reasonOf(returnErpArea(p.owner, id, { area: 'PAYMENTS', returnedCode: 'STARTED_IN_ERROR', expectedVersion: await p.version(id) }, CUTOVER_NOW));
    await untilWaiting(1);
    const at = new Date('2026-06-14T10:00:00.000Z');
    await rawRows(prisma, [['ErpPaymentBatch', {
        tenantId: p.w.T1, bookId, batchKind: 'SUPPLIER', currency: 'EUR', executionDay: at, batchStatus: 'RELEASED', preparedByUserIds: [p.w.user.clerk], contentHash: hash, limitId: 'limit', submittedByUserId: p.w.user.clerk, submittedAt: at,
        approvedAt: at, approvalExpiresAt: new Date('2026-06-20'), releasedByUserId: p.w.user.controller, releasedAt: at,
    }]]);
    paying.finish();
    await paying.done;
    expect(await back).toBe('ERP_CUTOVER_LIVE_EFFECTS');
    await expect(act(bookId, 'PAYMENTS')).resolves.toEqual({ rehearsal: false });
}, 60_000);

it('a workspace is not marked a rehearsal while its first book is being opened', async () => {
    const tenantId = p.w.T2;
    const stranger = await p.w.ctxOf(tenantId, 'owner2');
    let release: () => void = () => undefined;
    let held: () => void = () => undefined;
    const holding = new Promise<void>((r) => { held = r; });
    const gate = new Promise<void>((r) => { release = r; });
    // Somebody holds the book's code, so the book that is being opened stops halfway.
    const holder = prisma.$transaction(async (tx) => {
        await tx.$executeRawUnsafe('SELECT pg_advisory_xact_lock(hashtext($1))', `erp-book-code:${tenantId}:RACE`);
        held();
        await gate;
    }, { timeout: 30_000 });
    await holding;
    const opening = reasonOf(createErpBook(stranger, { code: 'RACE', entityLabel: 'Company', taxpayerId: '123456789', openingPeriod: '2026-05' }));
    await untilWaiting(1);
    const marking = reasonOf(markErpRehearsal(stranger));
    try {
        await untilWaiting(2);
    } finally {
        release();
    }
    await holder;
    expect([await opening, await marking]).toEqual(['resolved', 'ERP_REHEARSAL_HAS_BOOKS']);
    expect(await prisma.erpRehearsalWorkspace.count({ where: { tenantId } })).toBe(0);
}, 60_000);
