/**
 * Starting ERP in an area, and taking an area back (Inflect Business P27.3).
 *
 * An area starts on the signed figures: they are read again here and must be the
 * same. It is taken back only before ERP did anything outside the company in it.
 * After that the former system would not know what ERP did, so the way on is a
 * correction in ERP, never a second writer.
 */
import type { RequestContext } from '@/app-layer/types';
import { runInTenantContext, type PrismaTx } from '@/lib/db-context';
import { logEvent } from '@/app-layer/events/audit';
import { assertModuleDispatchOpen } from '@/app-layer/automation/module-dispatch-hold';
import { ConflictError } from '@/lib/errors/types';
import { dateAsDay } from '@/lib/erp/books';
import { addDays } from '@/lib/erp/sales';
import { ERP_AREAS, type ErpArea } from '@/lib/erp/cutover/areas';
import { ERP_AREA_RETURN_CODES, ERP_SERVICE_AREA, movedSections, sectionsToCompare, type ErpAreaReturnCode, type ErpFigures } from '@/lib/erp/cutover/plan';
import { assertErpPerson } from '../policy';
import { addErpIssuerRouteInTx } from '../routing';
import { oneClosePersonAllowedInTx } from '../close/approver';
import { oneOf } from '../tax-support';
import { dayOfBook, isErpRehearsalInTx, lockErpEffectsAloneInTx } from './authority';
import { cutoverHead, finishedRefusal } from './cutovers';
import { appendErpAuthorityChangedInTx } from './events';
import { readErpFiguresInTx, readFirstLiveEffectInTx } from './figures';
import { missingCapacities, readSignaturesInTx } from './signatures';
import {
    CUTOVER_TX, afterAreaLeft, areaOf, areasOf, assertCutoverOwner, assertCutoverVersion, cutoverSelect, freezeOf, lockCutoverInTx, moveAreaInTx, moveCutoverInTx,
    readCutoverItemsInTx, type CutoverBook, type CutoverDomainRow, type CutoverRow,
} from './support';

// ─── Starting ─────────────────────────────────────────────────────────────

const WAREHOUSES_MAX = 500;

/** Stock starts only where every warehouse of the company is already kept in ERP. */
async function stockRefusalInTx(db: PrismaTx, tenantId: string, bookId: string): Promise<ConflictError | null> {
    const kept = await db.erpWarehouseBook.findMany({ where: { tenantId, bookId }, select: { warehouseId: true }, orderBy: { id: 'asc' }, take: WAREHOUSES_MAX });
    const houses = await db.erpWarehouse.findMany({
        where: { tenantId, id: { in: kept.map((k) => k.warehouseId) }, status: { not: 'ARCHIVED' } }, select: { id: true, warehouseCode: true }, orderBy: { warehouseCode: 'asc' }, take: WAREHOUSES_MAX,
    });
    const open = await db.erpStockAuthority.findMany({
        where: { tenantId, warehouseId: { in: houses.map((h) => h.id) }, validTo: null, writer: 'ERP' }, select: { warehouseId: true }, orderBy: { id: 'asc' }, take: WAREHOUSES_MAX,
    });
    const missing = houses.filter((h) => !open.some((o) => o.warehouseId === h.id));
    if (houses.length > 0 && missing.length === 0) return null;
    return new ConflictError('Every warehouse of the company must be kept in ERP before its stock changes over.', { reason: 'ERP_CUTOVER_STOCK_NOT_OPEN', warehouses: missing.map((m) => m.warehouseCode) });
}

/** Why the area may not start now, or null. The caller holds the book's lock, or only wants to know, and may hand in figures it reads once for several areas. */
export async function activationRefusalInTx(
    db: PrismaTx, ctx: RequestContext, book: CutoverBook, cutover: CutoverRow, area: CutoverDomainRow, now: Date,
    readFigures: () => Promise<ErpFigures> = () => readErpFiguresInTx(db, ctx.tenantId, book.id, dateAsDay(cutover.cutoverDay)),
): Promise<ConflictError | null> {
    if (['CLOSED', 'RETURNED', 'ABANDONED'].includes(cutover.cutoverStatus)) return finishedRefusal(cutover);
    const freeze = freezeOf(cutover);
    if (area.domainState !== 'FROZEN' || cutover.freezeHash === null || !freeze) {
        return new ConflictError('An area starts on frozen records.', { reason: 'ERP_CUTOVER_NOT_FROZEN', area: area.domain, domainState: area.domainState });
    }
    if (await isErpRehearsalInTx(db, ctx.tenantId)) {
        return new ConflictError('A rehearsal never becomes the real books. Plan the cutover in the company\'s own workspace.', { reason: 'ERP_REHEARSAL_WORKSPACE' });
    }
    const cutoverDay = dateAsDay(cutover.cutoverDay);
    const today = dayOfBook(book.timeZone, now);
    if (today < cutoverDay) return new ConflictError('The cutover day has not come yet.', { reason: 'ERP_CUTOVER_DAY_NOT_COME', cutoverDay });
    const signatures = await readSignaturesInTx(db, ctx.tenantId, cutover);
    const missing = missingCapacities(cutover, signatures);
    if (missing.length > 0) return new ConflictError('Somebody has not signed the frozen records yet.', { reason: 'ERP_CUTOVER_NOT_SIGNED', missing });
    const signedBy = (capacity: string) => signatures.find((s) => s.capacity === capacity)?.signedByUserId;
    if (signedBy('OWNER') === signedBy('CONTROLLER') && !(await oneClosePersonAllowedInTx(db, ctx, book.id))) {
        return new ConflictError('The owner and the controller are two people.', { reason: 'ERP_CUTOVER_TWO_PEOPLE', capacity: 'CONTROLLER' });
    }
    const name = area.domain as ErpArea;
    const lapsed = (await readCutoverItemsInTx(db, ctx.tenantId, cutover.id))
        .filter((i) => i.itemCode === 'SERVICE_SIGN_OFF' && ERP_SERVICE_AREA[i.itemSubject as keyof typeof ERP_SERVICE_AREA] === name && i.validUntil !== null && dateAsDay(i.validUntil) < today)
        .map((i) => i.itemSubject);
    if (lapsed.length > 0) return new ConflictError('The proof that a tax service works has run out.', { reason: 'ERP_CUTOVER_SIGN_OFF_EXPIRED', services: lapsed });
    const first = cutover.cutoverStatus === 'FROZEN';
    const running = first ? await db.erpCutoverDomain.findFirst({ where: { tenantId: ctx.tenantId, bookId: book.id, domainState: 'NATIVE' }, select: { id: true } }) : null;
    const moved = movedSections(freeze.figures, await readFigures(), sectionsToCompare(name, first && !running, areasOf(cutover)));
    if (moved.length > 0) {
        return first
            ? new ConflictError('The figures moved since they were frozen. Take the freeze back, then freeze and sign again.', { reason: 'ERP_CUTOVER_FIGURES_MOVED', sections: moved })
            : new ConflictError('The figures of this area moved since they were frozen. Give the area up here and plan it again.', { reason: 'ERP_CUTOVER_AREA_FIGURES_MOVED', sections: moved });
    }
    return name === 'STOCK' ? stockRefusalInTx(db, ctx.tenantId, book.id) : null;
}

/** ERP's own numbers go on after the former system's last one, and its own issuing starts. */
async function startSalesInTx(db: PrismaTx, ctx: RequestContext, book: CutoverBook, cutover: CutoverRow): Promise<void> {
    const line = (await readCutoverItemsInTx(db, ctx.tenantId, cutover.id)).find((i) => i.itemCode === 'NUMBERS_CONTINUE');
    if (line && line.formerLastNumber !== null) {
        await db.erpNumberFloor.create({ data: { tenantId: ctx.tenantId, bookId: book.id, floorNumber: line.formerLastNumber, floorCause: 'CUTOVER', causeId: cutover.id } });
        await logEvent(db, ctx, {
            action: 'ERP_NUMBER_FLOOR_SET', entityType: 'ErpBook', entityId: book.id,
            detailsJson: { category: 'custom', event: 'erp_number_floor_set', cutoverId: cutover.id, floorCause: 'CUTOVER', floorNumber: line.formerLastNumber },
        });
    }
    const day = dateAsDay(cutover.cutoverDay);
    const last = await lastRouteInTx(db, ctx, book.id);
    if (last?.issuer === 'NATIVE_ERP' && dateAsDay(last.effectiveFrom) <= day) return;
    await addErpIssuerRouteInTx(db, ctx, book.id, { issuer: 'NATIVE_ERP', effectiveFrom: day });
}

const lastRouteInTx = (db: PrismaTx, ctx: RequestContext, bookId: string) =>
    db.erpIssuerRoute.findFirst({ where: { tenantId: ctx.tenantId, bookId }, orderBy: { revision: 'desc' }, select: { issuer: true, effectiveFrom: true } });

/** ERP becomes the one writer of the area, from the cutover day. */
export async function activateErpArea(ctx: RequestContext, cutoverId: string, input: { area: ErpArea; expectedVersion: number }, now = new Date()) {
    await assertErpPerson(ctx, 'accounting_approve', 'ErpCutover', cutoverId);
    await assertCutoverOwner(ctx, cutoverId);
    const name = oneOf(input.area, ERP_AREAS, 'area');
    return runInTenantContext(ctx, async (db) => {
        const { cutover, book } = await lockCutoverInTx(db, ctx, cutoverId);
        const area = areaOf(cutover, name);
        if (area.domainState === 'NATIVE') return { cutover: cutoverHead(cutover), replayed: true };
        const refused = await activationRefusalInTx(db, ctx, book, cutover, area, now);
        if (refused) throw refused;
        assertCutoverVersion(cutover, input.expectedVersion);
        await assertModuleDispatchOpen(db, ctx.tenantId, 'ERP');
        // The area first: the database lets ERP become the issuer only once it is.
        await moveAreaInTx(db, ctx, area, { domainState: 'NATIVE', nativeFrom: cutover.cutoverDay, nativeByUserId: ctx.userId as string, nativeAt: now });
        await moveCutoverInTx(db, ctx, cutover, cutover.cutoverStatus === 'FROZEN' ? { cutoverStatus: 'ACTIVE' } : {});
        if (name === 'SALES') await startSalesInTx(db, ctx, book, cutover);
        await appendErpAuthorityChangedInTx(db, ctx, { areaId: area.id });
        await logEvent(db, ctx, {
            action: 'ERP_AREA_ACTIVATED', entityType: 'ErpCutover', entityId: cutover.id,
            detailsJson: { category: 'custom', event: 'erp_area_activated', bookId: book.id, cutoverNo: cutover.cutoverNo, area: name, nativeFrom: dateAsDay(cutover.cutoverDay), freezeHash: cutover.freezeHash },
        });
        return { cutover: cutoverHead(await db.erpCutover.findUniqueOrThrow({ where: { id: cutover.id }, select: cutoverSelect })), replayed: false };
    }, CUTOVER_TX);
}

// ─── Taking back ──────────────────────────────────────────────────────────

/** Why the area may not go back to the former system, or null. */
export async function returnRefusalInTx(db: PrismaTx, ctx: RequestContext, book: CutoverBook, cutover: CutoverRow, area: CutoverDomainRow): Promise<ConflictError | null> {
    if (area.domainState !== 'NATIVE' || !area.nativeFrom) return new ConflictError('ERP is not the writer in this area.', { reason: 'ERP_CUTOVER_AREA_NOT_NATIVE', area: area.domain });
    if (cutover.cutoverStatus !== 'ACTIVE') return finishedRefusal(cutover);
    const live = await readFirstLiveEffectInTx(db, ctx.tenantId, book, area.domain as ErpArea, dateAsDay(area.nativeFrom));
    return live
        ? new ConflictError('ERP already did something outside the company in this area, so it stays with ERP. Correct it there.', { reason: 'ERP_CUTOVER_LIVE_EFFECTS', area: area.domain, effect: live.kind, since: live.at.toISOString() })
        : null;
}

/** Give an area back to the former system, before ERP did anything outside in it. */
export async function returnErpArea(ctx: RequestContext, cutoverId: string, input: { area: ErpArea; returnedCode: ErpAreaReturnCode; expectedVersion: number }, now = new Date()) {
    await assertErpPerson(ctx, 'accounting_approve', 'ErpCutover', cutoverId);
    await assertCutoverOwner(ctx, cutoverId);
    const name = oneOf(input.area, ERP_AREAS, 'area');
    const returnedCode = oneOf(input.returnedCode, ERP_AREA_RETURN_CODES, 'returnedCode');
    return runInTenantContext(ctx, async (db) => {
        const { cutover, book } = await lockCutoverInTx(db, ctx, cutoverId);
        const area = areaOf(cutover, name);
        if (area.domainState === 'RETURNED') return { cutover: cutoverHead(cutover), replayed: true };
        // While a restore holds ERP, what it did here may be missing from the records read below.
        await assertModuleDispatchOpen(db, ctx.tenantId, 'ERP');
        // An act under way finishes first and is seen below. Acts take this lock last, so waiting for it with the book's held is safe.
        await lockErpEffectsAloneInTx(db, book.id);
        const refused = await returnRefusalInTx(db, ctx, book, cutover, area);
        if (refused) throw refused;
        assertCutoverVersion(cutover, input.expectedVersion);
        await moveAreaInTx(db, ctx, area, { domainState: 'RETURNED', returnedByUserId: ctx.userId as string, returnedAt: now, returnedCode });
        await moveCutoverInTx(db, ctx, cutover, afterAreaLeft(cutover, name, ctx, now));
        await appendErpAuthorityChangedInTx(db, ctx, { areaId: area.id });
        if (name === 'SALES' && (await lastRouteInTx(db, ctx, book.id))?.issuer === 'NATIVE_ERP') {
            // From tomorrow: today may already hold a source routed to ERP.
            await addErpIssuerRouteInTx(db, ctx, book.id, { issuer: 'EXTERNAL_HANDOFF', effectiveFrom: addDays(dayOfBook(book.timeZone, now), 1) });
        }
        await logEvent(db, ctx, {
            action: 'ERP_AREA_RETURNED', entityType: 'ErpCutover', entityId: cutover.id,
            detailsJson: { category: 'custom', event: 'erp_area_returned', bookId: book.id, cutoverNo: cutover.cutoverNo, area: name, returnedCode, areas: areasOf(cutover) },
        });
        return { cutover: cutoverHead(await db.erpCutover.findUniqueOrThrow({ where: { id: cutover.id }, select: cutoverSelect })), replayed: false };
    }, CUTOVER_TX);
}
