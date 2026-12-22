/**
 * What a payment batch may be prepared from (Inflect Business P21.2): the
 * supplier items still owed, or the tax and salary amounts somebody approved,
 * each with what is already in payments and the verified accounts it may go
 * to.
 *
 * @module usecases/erp/payment-payables
 */
import { Prisma } from '@prisma/client';
import type { RequestContext } from '@/app-layer/types';
import { runInTenantContext, type PrismaTx } from '@/lib/db-context';
import { dateAsDay } from '@/lib/erp/books';
import { minorAsText } from '@/lib/erp/ledger';
import { ERP_BATCH_KINDS, ERP_LINE_RETRYABLE, type ErpBatchKind } from '@/lib/erp/payments';
import { readBankBook } from './bank-accounts';
import { dueDaysOf } from './open-items';
import { invalidPayment, paymentRoomInTx } from './payment-batches';
import { paidOutsideInTx, type ErpPaidOutside } from './payment-obligations';
import { assertErpPayrollPayments } from './payment-payees';
import { assertErpTreasury, erpPageSize, isErpRecordId } from './policy';

export interface ErpPayableItem {
    itemKind: 'OPEN_ITEM' | 'OBLIGATION';
    itemId: string;
    label: string | null;
    supplierId: string | null;
    entryDay: string | null;
    dueDay: string | null;
    /** What is still owed, what of it is already in payments, and the rest. */
    due: string;
    inPayments: string;
    remaining: string;
    disputed: boolean;
    /** An approved amount that seems to have been paid outside any batch; never of a supplier's item. */
    paidOutside: ErpPaidOutside | null;
    payees: { id: string; name: string; accountTail: string | null }[];
    /** Payments of it that failed and were not made again. */
    failed: { instructionId: string; amount: string; state: string; stateCode: string | null }[];
}

/** Payments that failed and were not made again, by the item they paid. */
async function failedPaymentsOf(db: PrismaTx, ctx: RequestContext, where: Prisma.ErpPaymentInstructionWhereInput) {
    const rows = await db.erpPaymentInstruction.findMany({
        where: { ...where, tenantId: ctx.tenantId, lineState: { in: [...ERP_LINE_RETRYABLE] } },
        select: { id: true, openItemId: true, obligationId: true, amountMinor: true, lineState: true, stateCode: true }, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], take: 500,
    });
    const again = rows.length === 0 ? [] : await db.erpPaymentInstruction.findMany({
        where: { tenantId: ctx.tenantId, retryOfInstructionId: { in: rows.map((r) => r.id) }, lineState: { not: 'WITHDRAWN' } }, select: { retryOfInstructionId: true }, take: rows.length,
    });
    const taken = new Set(again.map((r) => r.retryOfInstructionId));
    const of = new Map<string, ErpPayableItem['failed']>();
    for (const r of rows) {
        const itemId = r.openItemId ?? r.obligationId;
        if (!itemId || taken.has(r.id)) continue;
        of.set(itemId, [...(of.get(itemId) ?? []), { instructionId: r.id, amount: minorAsText(r.amountMinor), state: r.lineState, stateCode: r.stateCode }]);
    }
    return of;
}

async function verifiedPayees(db: PrismaTx, ctx: RequestContext, bookId: string, where: Prisma.ErpPayeeWhereInput) {
    return db.erpPayee.findMany({
        where: { ...where, tenantId: ctx.tenantId, bookId, payeeStatus: 'VERIFIED' }, select: { id: true, supplierId: true, payeeLegalName: true, payeeAccountTail: true },
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], take: 1000,
    });
}
const payeeLine = (p: { id: string; payeeLegalName: string; payeeAccountTail: string | null }) => ({ id: p.id, name: p.payeeLegalName, accountTail: p.payeeAccountTail });

async function supplierItems(db: PrismaTx, ctx: RequestContext, bookId: string, currency: string, take: number, cursor: string | null): Promise<ErpPayableItem[]> {
    // Settled items stay in the table for good, so the database leaves them out.
    const open = await db.$queryRaw<{ id: string }[]>(Prisma.sql`
        SELECT i."id" FROM "ErpOpenItem" i
        WHERE i."tenantId" = ${ctx.tenantId} AND i."bookId" = ${bookId} AND i."currency" = ${currency} AND i."supplierId" IS NOT NULL AND i."signedMinor" < 0
          AND -i."signedMinor" > COALESCE((SELECT sum(a."amountMinor") FROM "ErpAllocation" a WHERE a."tenantId" = i."tenantId" AND a."creditItemId" = i."id" AND a."reversedAt" IS NULL), 0)
          ${cursor ? Prisma.sql`AND (i."entryDate", i."id") > (SELECT c."entryDate", c."id" FROM "ErpOpenItem" c WHERE c."id" = ${cursor} AND c."tenantId" = ${ctx.tenantId})` : Prisma.empty}
        ORDER BY i."entryDate", i."id" LIMIT ${take}`);
    const ids = open.map((o) => o.id);
    if (ids.length === 0) return [];
    const rows = await db.erpOpenItem.findMany({
        where: { tenantId: ctx.tenantId, id: { in: ids } }, select: { id: true, journalId: true, supplierId: true, documentRef: true, entryDate: true }, orderBy: [{ entryDate: 'asc' }, { id: 'asc' }], take: ids.length,
    });
    const due = await dueDaysOf(db, ctx, [...new Set(rows.map((r) => r.journalId))]);
    const { dueMinor, heldMinor, roomMinor } = await paymentRoomInTx(db, ctx, { openItemIds: ids, obligationIds: [] });
    const disputed = new Set((await db.erpOpenItemDispute.findMany({
        where: { tenantId: ctx.tenantId, openItemId: { in: ids }, disputeStatus: 'OPEN' }, select: { openItemId: true }, take: ids.length,
    })).map((d) => d.openItemId));
    const failed = await failedPaymentsOf(db, ctx, { openItemId: { in: ids } });
    const payees = await verifiedPayees(db, ctx, bookId, { supplierId: { in: [...new Set(rows.flatMap((r) => r.supplierId ?? []))] } });
    return rows.map((r) => ({
        itemKind: 'OPEN_ITEM', itemId: r.id, label: r.documentRef, supplierId: r.supplierId, entryDay: dateAsDay(r.entryDate), dueDay: due.get(r.journalId) ?? null,
        due: minorAsText(dueMinor.get(r.id) ?? 0), inPayments: minorAsText(heldMinor.get(r.id) ?? 0), remaining: minorAsText(Math.max(0, roomMinor.get(r.id) ?? 0)),
        disputed: disputed.has(r.id), paidOutside: null, payees: payees.filter((p) => p.supplierId === r.supplierId).map(payeeLine), failed: failed.get(r.id) ?? [],
    }));
}

async function approvedAmounts(db: PrismaTx, ctx: RequestContext, bookId: string, kind: 'TAX' | 'PAYROLL', currency: string, take: number, cursor: string | null): Promise<ErpPayableItem[]> {
    const open = await db.$queryRaw<{ id: string }[]>(Prisma.sql`
        SELECT o."id" FROM "ErpPaymentObligation" o
        WHERE o."tenantId" = ${ctx.tenantId} AND o."bookId" = ${bookId} AND o."currency" = ${currency} AND o."obligationKind" = ${kind} AND o."obligationStatus" = 'APPROVED'
          AND o."amountMinor" > COALESCE((SELECT sum(p."amountMinor") FROM "ErpPaymentInstruction" p WHERE p."tenantId" = o."tenantId" AND p."obligationId" = o."id" AND p."lineState" = 'SETTLED'), 0)
          ${cursor ? Prisma.sql`AND (o."dueDay", o."id") > (SELECT c."dueDay", c."id" FROM "ErpPaymentObligation" c WHERE c."id" = ${cursor} AND c."tenantId" = ${ctx.tenantId})` : Prisma.empty}
        ORDER BY o."dueDay", o."id" LIMIT ${take}`);
    const ids = open.map((o) => o.id);
    if (ids.length === 0) return [];
    const rows = await db.erpPaymentObligation.findMany({
        where: { tenantId: ctx.tenantId, id: { in: ids } }, select: { id: true, obligationLabel: true, payeeId: true, dueDay: true, ledgerAccountId: true, decidedAt: true }, orderBy: [{ dueDay: 'asc' }, { id: 'asc' }], take: ids.length,
    });
    const { dueMinor, heldMinor, roomMinor } = await paymentRoomInTx(db, ctx, { openItemIds: [], obligationIds: ids });
    const outside = await paidOutsideInTx(db, ctx, rows.flatMap((r) =>
        (r.decidedAt ? [{ id: r.id, bookId, ledgerAccountId: r.ledgerAccountId, currency, remainingMinor: Math.max(0, roomMinor.get(r.id) ?? 0), approvedAt: r.decidedAt }] : [])));
    const failed = await failedPaymentsOf(db, ctx, { obligationId: { in: ids } });
    const payees = await verifiedPayees(db, ctx, bookId, { id: { in: [...new Set(rows.map((r) => r.payeeId))] } });
    return rows.map((r) => ({
        itemKind: 'OBLIGATION', itemId: r.id, label: r.obligationLabel, supplierId: null, entryDay: null, dueDay: dateAsDay(r.dueDay),
        due: minorAsText(dueMinor.get(r.id) ?? 0), inPayments: minorAsText(heldMinor.get(r.id) ?? 0), remaining: minorAsText(Math.max(0, roomMinor.get(r.id) ?? 0)),
        disputed: false, paidOutside: outside.get(r.id) ?? null, payees: payees.filter((p) => p.id === r.payeeId).map(payeeLine), failed: failed.get(r.id) ?? [],
    }));
}

/** What may be paid in one currency, a page at a time, oldest first. Salaries only for somebody who may read payroll. */
export async function listErpPayableItems(ctx: RequestContext, bookId: string, q: { currency: string; kind: ErpBatchKind; limit?: number; cursor?: string }) {
    await assertErpTreasury(ctx, 'view', 'ErpBook', bookId);
    if (!(ERP_BATCH_KINDS as readonly unknown[]).includes(q.kind)) invalidPayment('kind', 'Unknown batch kind.');
    if (!/^[A-Z]{3}$/.test(q.currency)) invalidPayment('currency', 'A currency is three capital letters.');
    if (q.kind === 'PAYROLL') await assertErpPayrollPayments(ctx, 'ErpBook', bookId);
    const take = erpPageSize(q.limit);
    const cursor = q.cursor && isErpRecordId(q.cursor) ? q.cursor : null;
    return runInTenantContext(ctx, async (db) => {
        await readBankBook(db, ctx, bookId);
        const rows = q.kind === 'SUPPLIER' ? await supplierItems(db, ctx, bookId, q.currency, take + 1, cursor) : await approvedAmounts(db, ctx, bookId, q.kind, q.currency, take + 1, cursor);
        const items = rows.slice(0, take);
        return { bookId, kind: q.kind, currency: q.currency, items, nextCursor: rows.length > take ? items[items.length - 1].itemId : null };
    });
}
