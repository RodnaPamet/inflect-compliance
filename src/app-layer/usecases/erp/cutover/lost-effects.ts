/**
 * What a database restore lost (Inflect Business P27, rule 13): the list, and
 * a person settling each line.
 *
 * A line is something that left ERP and that the restored database does not
 * show. It stays OPEN, and the hold with it, until an approver settles it:
 *
 *   RECORDED_AGAIN    it is here again. A sales document only through its
 *                     recovery (`recover-document.ts`), which keeps its number;
 *                     anything else by naming the record, which must show that
 *                     it left and be about the same thing.
 *   CONFIRMED_ABSENT  it never happened: the bank, the portal or the customer
 *                     has no trace of it. Evidence is named.
 *   SETTLED_OUTSIDE   it happened and is dealt with outside ERP. Evidence is
 *                     named. A payment is settled so only once the books no
 *                     longer show the item as owed, or it would be paid twice.
 *
 * Settling writes nothing else and sends nothing.
 */
import type { Prisma } from '@prisma/client';
import type { RequestContext } from '@/app-layer/types';
import { runInTenantContext, type PrismaTx } from '@/lib/db-context';
import { logEvent } from '@/app-layer/events/audit';
import { badRequest, ConflictError, notFound } from '@/lib/errors/types';
import { dateAsDay } from '@/lib/erp/books';
import {
    ERP_LOST_EFFECT_SETTLEMENTS,
    ErpRestoreManifestError,
    lostEffectReference,
    parseErpRestoreEffect,
    type ErpLostEffectKind,
    type ErpLostEffectSettlement,
} from '@/lib/erp/restore-hold';
import { obligationRemainingInTx } from '../payment-obligations';
import { assertErp, assertErpPerson, erpPageSize, erpStaleVersion, holdsErpKey, isErpPerson, isErpRecordId } from '../policy';
import { erpManifestOf, findLostEffectsInTx, lostEffectData, openErpHoldInTx } from '../restore-hold';
import { cleanTaxRef } from '../tax-support';
import { appendErpEffectUnconfirmedInTx } from './events';

export type ErpLostEffectRow = Prisma.ErpLostEffectGetPayload<object>;

export interface ErpLostEffectView {
    readonly id: string;
    readonly bookId: string;
    readonly kind: ErpLostEffectKind;
    readonly reference: string;
    readonly sourceReference: string | null;
    readonly documentNumber: number | null;
    readonly happenedOn: string;
    readonly state: 'OPEN' | 'SETTLED';
    readonly settlement: ErpLostEffectSettlement | null;
    readonly settledTargetId: string | null;
    readonly evidenceReference: string | null;
    readonly settledAt: string | null;
    readonly version: number;
    /** `recover`: record the lost sales document again. `settle`: any other settlement. */
    readonly can: { readonly recover: boolean; readonly settle: boolean };
}

export function lostEffectView(ctx: RequestContext, e: ErpLostEffectRow): ErpLostEffectView {
    const settle = e.effectState === 'OPEN' && isErpPerson(ctx) && holdsErpKey(ctx, 'accounting_approve');
    return {
        id: e.id, bookId: e.bookId, kind: e.effectKind as ErpLostEffectKind, reference: e.effectReference, sourceReference: e.sourceReference, documentNumber: e.documentNumber,
        happenedOn: dateAsDay(e.happenedOn), state: e.effectState as 'OPEN' | 'SETTLED', settlement: e.settledCode as ErpLostEffectSettlement | null,
        settledTargetId: e.settledTargetId, evidenceReference: e.evidenceReference, settledAt: e.settledAt?.toISOString() ?? null, version: e.version,
        can: { recover: settle && e.effectKind === 'SALES_DOCUMENT' && holdsErpKey(ctx, 'accounting_manage'), settle },
    };
}

/** What restores lost here, the open lines first. */
export async function listErpLostEffects(ctx: RequestContext, query: { holdId?: string; state?: 'OPEN' | 'SETTLED'; limit?: number; cursor?: string } = {}) {
    await assertErp(ctx, 'view', 'ErpLostEffect');
    const take = erpPageSize(query.limit);
    return runInTenantContext(ctx, async (db) => {
        const rows = await db.erpLostEffect.findMany({
            where: { tenantId: ctx.tenantId, ...(query.holdId ? { holdId: query.holdId } : {}), ...(query.state ? { effectState: query.state } : {}) },
            orderBy: [{ effectState: 'asc' }, { id: 'asc' }], take: take + 1, ...(query.cursor ? { cursor: { id: query.cursor }, skip: 1 } : {}),
        });
        const page = rows.slice(0, take);
        return { items: page.map((e) => lostEffectView(ctx, e)), nextCursor: rows.length > take ? page[page.length - 1].id : null };
    });
}

/** Adding a line and releasing the hold take turns. */
export async function lockLostEffectsInTx(db: PrismaTx, tenantId: string): Promise<void> {
    await db.$executeRawUnsafe('SELECT pg_advisory_xact_lock(hashtext($1))', `erp-lost-effects:${tenantId}`);
}

/** The line, read under its row lock. */
export async function lockLostEffectInTx(db: PrismaTx, ctx: RequestContext, lostEffectId: string): Promise<ErpLostEffectRow> {
    if (isErpRecordId(lostEffectId)) {
        await db.$queryRaw`SELECT "id" FROM "ErpLostEffect" WHERE "id" = ${lostEffectId} AND "tenantId" = ${ctx.tenantId} FOR UPDATE`;
        const row = await db.erpLostEffect.findFirst({ where: { id: lostEffectId, tenantId: ctx.tenantId } });
        if (row) return row;
    }
    throw notFound('Lost effect not found.');
}

export function lostEffectSettled(e: ErpLostEffectRow): ConflictError {
    return new ConflictError('This was settled already.', { reason: 'ERP_LOST_EFFECT_SETTLED', settledCode: e.settledCode, version: e.version });
}

/** Write a settlement on a line read under its lock. */
export async function settleLostEffectInTx(
    db: PrismaTx, ctx: RequestContext, e: ErpLostEffectRow, by: { settlement: ErpLostEffectSettlement; targetId: string | null; evidenceReference: string | null },
): Promise<ErpLostEffectRow> {
    const settled = await db.erpLostEffect.updateMany({
        where: { id: e.id, tenantId: ctx.tenantId, effectState: 'OPEN', version: e.version },
        data: {
            effectState: 'SETTLED', settledCode: by.settlement, settledTargetId: by.targetId, evidenceReference: by.evidenceReference,
            settledByUserId: ctx.userId as string, settledAt: new Date(), version: e.version + 1,
        },
    });
    if (settled.count !== 1) throw erpStaleVersion('lost effect', { id: e.id });
    await logEvent(db, ctx, {
        action: 'ERP_LOST_EFFECT_SETTLED', entityType: 'ErpLostEffect', entityId: e.id,
        detailsJson: {
            category: 'custom', event: 'erp_lost_effect_settled', holdId: e.holdId, bookId: e.bookId, effectKind: e.effectKind, effectReference: e.effectReference,
            documentNumber: e.documentNumber, settledCode: by.settlement, settledTargetId: by.targetId,
        },
    });
    return db.erpLostEffect.findFirstOrThrow({ where: { id: e.id, tenantId: ctx.tenantId } });
}

export interface SettleErpLostEffectInput {
    readonly expectedVersion: number;
    readonly settlement: ErpLostEffectSettlement;
    /** RECORDED_AGAIN: the record. SETTLED_OUTSIDE of a payment: the item it paid, when it was entered again under another id. */
    readonly targetId?: string | null;
    /** Where the proof is kept. Not needed for RECORDED_AGAIN. */
    readonly evidenceReference?: string | null;
}

/** Settle one line, as an approver. The same settlement again answers with it. */
export async function settleErpLostEffect(ctx: RequestContext, lostEffectId: string, input: SettleErpLostEffectInput): Promise<ErpLostEffectView & { replayed: boolean }> {
    await assertErpPerson(ctx, 'accounting_approve', 'ErpLostEffect', lostEffectId);
    const settlement = ERP_LOST_EFFECT_SETTLEMENTS.find((s) => s === input.settlement);
    if (!settlement) throw badRequest('This is not one of the listed codes.', { reason: 'ERP_FIELD_INVALID', field: 'settlement' });
    const again = settlement === 'RECORDED_AGAIN';
    if (input.targetId !== undefined && input.targetId !== null && !isErpRecordId(input.targetId)) throw badRequest('This is not a record id.', { reason: 'ERP_FIELD_INVALID', field: 'targetId' });
    const named = input.targetId ?? null;
    const evidenceReference = again && !input.evidenceReference ? null : cleanTaxRef(input.evidenceReference, 'evidenceReference');
    return runInTenantContext(ctx, async (db) => {
        const e = await lockLostEffectInTx(db, ctx, lostEffectId);
        const kind = e.effectKind as ErpLostEffectKind;
        if (e.effectState === 'SETTLED') {
            const same = e.settledCode === settlement && e.evidenceReference === evidenceReference && (named === null || e.settledTargetId === named) && e.version === input.expectedVersion + 1;
            if (same) return { ...lostEffectView(ctx, e), replayed: true };
            throw lostEffectSettled(e);
        }
        if (e.version !== input.expectedVersion) throw erpStaleVersion('lost effect', lostEffectView(ctx, e));
        const hold = await openErpHoldInTx(db, ctx.tenantId);
        let targetId: string | null = null;
        if (again) {
            if (kind === 'SALES_DOCUMENT') {
                throw new ConflictError('A lost sales document is recorded again by its recovery, so it keeps its number.', { reason: 'ERP_LOST_DOCUMENT_NEEDS_RECOVERY' });
            }
            if (named === null) throw badRequest('Name the record that was made again.', { reason: 'ERP_FIELD_INVALID', field: 'targetId' });
            if (!(await showsItLeftInTx(db, ctx, e, named))) {
                throw new ConflictError('This record is not the lost one made again: it must be of the same kind, about the same source, and have left ERP.', { reason: 'ERP_LOST_EFFECT_TARGET' });
            }
            targetId = named;
        } else if (settlement === 'SETTLED_OUTSIDE' && kind === 'PAYMENT_BATCH') {
            targetId = await assertNotOwedInTx(db, ctx, e, named ?? e.sourceReference ?? '', hold.heldAt);
        } else if (named !== null) {
            throw badRequest('Only a record made again, or the item a payment paid, is named here.', { reason: 'ERP_FIELD_INVALID', field: 'targetId' });
        }
        if (settlement === 'SETTLED_OUTSIDE' && kind === 'SALES_DOCUMENT') await assertNumberIsFreeInTx(db, ctx, e, hold.restoredFromAt);
        return { ...lostEffectView(ctx, await settleLostEffectInTx(db, ctx, e, { settlement, targetId, evidenceReference })), replayed: false };
    });
}

/** Whether a document carrying a lost document's number is that document: it has its id, or the backup kept it. */
export function isLostDocument(d: { id: string; issuedAt: Date | null }, e: Pick<ErpLostEffectRow, 'effectReference'>, restoredFromAt: Date): boolean {
    return d.id === e.effectReference || (d.issuedAt !== null && d.issuedAt.getTime() <= restoredFromAt.getTime());
}

export function numberTaken(d: { id: string; documentNumber: string | null }): ConflictError {
    return new ConflictError('Another document here took this number after the restore. Void that one, and settle this one outside ERP.', {
        reason: 'ERP_RESTORE_NUMBER_TAKEN', documentId: d.id, documentNumber: d.documentNumber,
    });
}

/**
 * An invoice kept outside ERP must not share its number with a live one here.
 * A posted one can no longer be voided: it is corrected by a credit note once
 * ERP is released, so it does not stop the settlement.
 */
async function assertNumberIsFreeInTx(db: PrismaTx, ctx: RequestContext, e: ErpLostEffectRow, restoredFromAt: Date): Promise<void> {
    const d = await db.erpSalesDocument.findFirst({
        where: { tenantId: ctx.tenantId, bookId: e.bookId, number: e.documentNumber, status: 'ISSUED' }, select: { id: true, documentNumber: true, issuedAt: true, journalId: true },
    });
    if (!d) return;
    if (isLostDocument(d, e, restoredFromAt)) {
        throw new ConflictError('A lost sales document is recorded again by its recovery, so it keeps its number.', { reason: 'ERP_LOST_DOCUMENT_NEEDS_RECOVERY' });
    }
    if (d.journalId === null) throw numberTaken(d);
}

/** Whether a record here is the lost effect again: its kind, its source, and past the step where it leaves. */
async function showsItLeftInTx(db: PrismaTx, ctx: RequestContext, e: ErpLostEffectRow, id: string): Promise<boolean> {
    const base = { id, tenantId: ctx.tenantId };
    const source = e.sourceReference ?? '';
    const select = { id: true } as const;
    switch (e.effectKind as ErpLostEffectKind) {
        case 'PAYMENT_BATCH':
            return (await db.erpPaymentBatch.findFirst({
                where: {
                    ...base, bookId: e.bookId, batchStatus: 'RELEASED',
                    instructions: { some: { OR: [{ openItemId: source }, { obligationId: source }], lineState: { notIn: ['PREPARED', 'WITHDRAWN', 'REJECTED', 'RETURNED'] } } },
                },
                select,
            })) !== null;
        case 'FILING': {
            const attempt = await db.erpFilingAttempt.findFirst({ where: { ...base, bookId: e.bookId, filingId: source, attemptStatus: { notIn: ['READY', 'NOT_SENT'] } }, select });
            if (attempt) return true;
            const obligation = await db.erpFilingObligation.findFirst({ where: { tenantId: ctx.tenantId, id: source, bookId: e.bookId }, select: { id: true, service: true, periodLabel: true, status: true } });
            if (!obligation) return false;
            if (id === obligation.id) return obligation.status === 'HANDED_OFF' || obligation.status === 'FILED';
            return (await db.erpTaxPackage.findFirst({
                where: { ...base, bookId: e.bookId, taxService: obligation.service, periodCode: obligation.periodLabel, packageStatus: { in: ['RECEIVED', 'ACCEPTED', 'REJECTED'] } }, select,
            })) !== null;
        }
        case 'DECLARATION':
            return (await db.erpDeclarationAttempt.findFirst({
                where: { ...base, bookId: e.bookId, OR: [{ declarationId: source }, { certificateId: source }], attemptStatus: { notIn: ['READY', 'NOT_SENT'] } }, select,
            })) !== null;
        case 'REGISTER_RECORD':
            return (await db.erpEmploymentSubmission.findFirst({
                where: { ...base, eventId: source, employment: { bookId: e.bookId }, handedOffAt: { not: null }, status: { not: 'CANCELLED' } }, select,
            })) !== null;
        case 'SALES_DOCUMENT': return false;
    }
}

/**
 * The item a lost payment paid must not still be owed here, or the next batch
 * pays it again. It is owed until the bank's own line is matched to it, or the
 * amount is withdrawn. A part payment counts once something was matched to the
 * item since the hold.
 */
async function assertNotOwedInTx(db: PrismaTx, ctx: RequestContext, e: ErpLostEffectRow, itemId: string, heldAt: Date): Promise<string> {
    const tenantId = ctx.tenantId;
    const known = await db.erpBook.count({ where: { id: e.bookId, tenantId } });
    // A book made after the restore point is made again under another id, and its items with it.
    const where = { id: itemId, tenantId, ...(known > 0 ? { bookId: e.bookId } : {}) };
    const obligation = await db.erpPaymentObligation.findFirst({ where, select: { id: true } });
    const item = obligation ? null : await db.erpOpenItem.findFirst({ where, select: { id: true, signedMinor: true } });
    if (!obligation && !item) {
        throw new ConflictError('What this payment paid is not in the books. Enter it again first and name it here, so it is not paid twice.', { reason: 'ERP_LOST_PAYMENT_ITEM_MISSING' });
    }
    const planned = await db.erpPaymentInstruction.count({
        where: { tenantId, OR: [{ openItemId: itemId }, { obligationId: itemId }], batch: { batchStatus: { in: ['PREPARED', 'SUBMITTED', 'APPROVED'] } }, lineState: 'PREPARED' },
    });
    if (planned > 0) throw new ConflictError('A payment batch still plans to pay this. Cancel that batch first.', { reason: 'ERP_LOST_PAYMENT_PLANNED' });
    let owed: number;
    if (item) {
        const matched = await db.erpAllocation.findMany({
            where: { tenantId, creditItemId: item.id, reversedAt: null }, select: { amountMinor: true, createdAt: true }, orderBy: { createdAt: 'desc' }, take: 1_000,
        });
        owed = matched.some((a) => a.createdAt.getTime() >= heldAt.getTime()) ? 0 : -item.signedMinor - matched.reduce((n, a) => n + a.amountMinor, 0);
    } else {
        owed = (await obligationRemainingInTx(db, ctx, [itemId])).get(itemId) ?? 0;
    }
    if (owed > 0) {
        throw new ConflictError('The books still show this as owed. Match the bank\'s line to it, or withdraw the amount, first.', { reason: 'ERP_LOST_PAYMENT_STILL_OWED' });
    }
    return itemId;
}

/**
 * Add an effect the manifest left out, found while the hold is open. A sales
 * document's number also becomes a floor. Naming one this database shows, or
 * one on the list already, is refused.
 */
export async function recordErpLostEffect(ctx: RequestContext, effect: unknown): Promise<ErpLostEffectView> {
    await assertErpPerson(ctx, 'accounting_approve', 'ErpLostEffect');
    let line;
    try {
        line = parseErpRestoreEffect(effect);
    } catch (err) {
        if (err instanceof ErpRestoreManifestError) throw badRequest(err.message, { reason: 'ERP_LOST_EFFECT_INVALID', code: err.code });
        throw err;
    }
    return runInTenantContext(ctx, async (db) => {
        // The release takes this lock too, so a line is never added to a released hold.
        await lockLostEffectsInTx(db, ctx.tenantId);
        const hold = await openErpHoldInTx(db, ctx.tenantId);
        // A book made after the restore point is gone too, and only the manifest still names it.
        const known = await db.erpBook.findFirst({ where: { id: line.bookId, tenantId: ctx.tenantId }, select: { id: true } });
        if (!known && !erpManifestOf(hold).books.some((b) => b.bookId === line.bookId)) throw notFound('Book not found.');
        const listed = await db.erpLostEffect.findFirst({
            where: {
                tenantId: ctx.tenantId, holdId: hold.id,
                OR: [
                    { effectKind: line.kind, effectReference: lostEffectReference(line) },
                    ...(line.documentNumber === undefined ? [] : [{ effectKind: 'SALES_DOCUMENT', bookId: line.bookId, documentNumber: line.documentNumber }]),
                ],
            },
            select: { id: true },
        });
        if (listed) throw new ConflictError('This is on the list already.', { reason: 'ERP_LOST_EFFECT_LISTED', lostEffectId: listed.id });
        const lost = await findLostEffectsInTx(db, ctx.tenantId, [line], hold.restoredFromAt);
        if (lost.length === 0) throw new ConflictError('The database shows this already: nothing was lost.', { reason: 'ERP_LOST_EFFECT_KNOWN' });
        const row = await db.erpLostEffect.create({ data: lostEffectData(ctx.tenantId, hold.id, line) });
        if (line.documentNumber !== undefined) {
            await db.erpNumberFloor.create({ data: { tenantId: ctx.tenantId, bookId: line.bookId, floorCause: 'RESTORE', causeId: row.id, floorNumber: line.documentNumber } });
        }
        await appendErpEffectUnconfirmedInTx(db, ctx, { kind: 'LOST_EFFECT', id: row.id });
        await logEvent(db, ctx, {
            action: 'ERP_LOST_EFFECT_RECORDED', entityType: 'ErpLostEffect', entityId: row.id,
            detailsJson: {
                category: 'custom', event: 'erp_lost_effect_recorded', holdId: hold.id, bookId: row.bookId, effectKind: row.effectKind, effectReference: row.effectReference, documentNumber: row.documentNumber,
            },
        });
        return lostEffectView(ctx, row);
    });
}

/**
 * Refuse to do again, for a source, what a restore lost and nobody settled. A
 * source whose invoice was settled outside ERP keeps being refused: that
 * invoice exists.
 */
export async function assertNoLostEffectInTx(db: PrismaTx, tenantId: string, about: { bookId: string; sourceReference: string; kind: ErpLostEffectKind }): Promise<void> {
    const lost = await db.erpLostEffect.findFirst({
        where: {
            tenantId, bookId: about.bookId, effectKind: about.kind, sourceReference: about.sourceReference,
            OR: [{ effectState: 'OPEN' }, ...(about.kind === 'SALES_DOCUMENT' ? [{ settledCode: 'SETTLED_OUTSIDE' }] : [])],
        },
        orderBy: { effectState: 'asc' }, select: { id: true, effectState: true, documentNumber: true },
    });
    if (!lost) return;
    const named = { lostEffectId: lost.id, documentNumber: lost.documentNumber };
    if (lost.effectState === 'OPEN') {
        throw new ConflictError('This was done before the database was restored. Settle what the restore lost first.', { reason: 'ERP_EFFECT_LOST_IN_RESTORE', ...named });
    }
    throw new ConflictError('This source has an invoice that was settled outside ERP after a restore. It is not invoiced again.', { reason: 'ERP_EFFECT_SETTLED_OUTSIDE', ...named });
}
