/**
 * Saying that a supplier's bill is not for goods on an order (Inflect
 * Business P25.3f), so that it posts although its supplier has an open one.
 *
 * A person who may post the bill (`erp_accounting.accounting_manage`) says so
 * once per bill, with a closed reason: SERVICE, RENT_OR_UTILITIES,
 * GOODS_NOT_ORDERED, or OTHER with a note. For the last two the bill still
 * waits until somebody else, holding the key that accepts a mismatch
 * (`erp_inventory.approve`), confirms it: nobody passes their own unordered
 * goods. An API key, an agent and a job do neither.
 *
 * A bill that was compared with an order is decided by its match, so it takes
 * no statement. The other way round stays open: a bill with a statement may
 * still be compared, and its match then decides (a held one holds it).
 *
 * The note is encrypted and in no audit row. Every write takes the bill's
 * book lock, the one its posting and its match take.
 *
 * @module usecases/erp/bill-order-statements
 */
import type { Prisma } from '@prisma/client';
import type { RequestContext } from '@/app-layer/types';
import { runInTenantContext, type PrismaTx } from '@/lib/db-context';
import { logEvent } from '@/app-layer/events/audit';
import { badRequest, ConflictError, forbidden, notFound } from '@/lib/errors/types';
import { sanitizePlainText } from '@/lib/security/sanitize';
import {
    ERP_BILL_ORDER_STATEMENT_CODES,
    ERP_BILL_STATEMENT_WORDS_MAX,
    statementNeedsSecondPerson,
    statementStands,
} from '@/lib/erp/bill-order-need';
import { lockBillInTx } from './bill-matches';
import { readOpenOrdersInTx } from './bill-order-needs';
import { assertErp, assertErpCommandId, assertErpInventoryPerson, assertErpPerson, erpFingerprint, erpStaleVersion, isErpRecordId, recordErpDenial } from './policy';

const statementSelect = {
    id: true, billId: true, reasonCode: true, orderStatementNote: true, statedByUserId: true, createdAt: true, confirmedByUserId: true, confirmedAt: true, version: true,
} satisfies Prisma.ErpBillOrderStatementSelect;
type StatementRow = Prisma.ErpBillOrderStatementGetPayload<{ select: typeof statementSelect }>;

export function statementView({ orderStatementNote, ...row }: StatementRow) {
    return { ...row, note: orderStatementNote, stands: statementStands(row) };
}
export type ErpBillOrderStatementView = ReturnType<typeof statementView>;

async function statementOf(db: PrismaTx, ctx: RequestContext, billId: string): Promise<StatementRow | null> {
    return db.erpBillOrderStatement.findFirst({ where: { tenantId: ctx.tenantId, billId }, select: statementSelect });
}

/** What was said about a bill, and its supplier's open orders as they are now. */
export async function getErpBillOrderStatement(ctx: RequestContext, billId: string) {
    await assertErp(ctx, 'view', 'ErpSupplierBill', billId);
    return runInTenantContext(ctx, async (db) => {
        const bill = isErpRecordId(billId)
            ? await db.erpSupplierBill.findFirst({ where: { id: billId, tenantId: ctx.tenantId }, select: { id: true, supplierId: true, currency: true } })
            : null;
        if (!bill) throw notFound('Supplier bill not found.');
        const statement = await statementOf(db, ctx, bill.id);
        return {
            billId: bill.id,
            statement: statement ? statementView(statement) : null,
            openOrders: (await readOpenOrdersInTx(db, ctx, [bill.supplierId]))(bill.supplierId, bill.currency),
        };
    });
}

export interface ErpBillOrderStatementInput {
    reasonCode: string;
    /** What OTHER means; refused beside any other reason. */
    note?: string | null;
    commandId: string;
}

function cleanNote(reasonCode: string, raw: string | null | undefined): string | null {
    const text = typeof raw === 'string' ? sanitizePlainText(raw).trim() : '';
    if (reasonCode !== 'OTHER') {
        if (text) throw badRequest('Only the reason “Other” takes a note.', { reason: 'ERP_FIELD_INVALID', field: 'note' });
        return null;
    }
    if (!text || text.length > ERP_BILL_STATEMENT_WORDS_MAX) {
        throw badRequest('Say in up to 500 characters what the bill is for.', { reason: 'ERP_FIELD_INVALID', field: 'note' });
    }
    return text;
}

/** The bill under its book's lock, open to a statement or its confirmation. */
async function lockStatableBill(db: PrismaTx, ctx: RequestContext, billId: string): Promise<{ id: string; supplierId: string }> {
    const { bill, posted } = await lockBillInTx(db, ctx, billId);
    if (!bill) throw new ConflictError('Only an approved bill is stated not to be for an order.', { reason: 'ERP_BILL_STATE' });
    if (posted) throw new ConflictError('The bill is posted. Nothing is stated about it any more.', { reason: 'ERP_BILL_POSTED' });
    const match = await db.erpBillMatch.findFirst({ where: { tenantId: ctx.tenantId, billId: bill.id }, select: { id: true } });
    if (match) {
        throw new ConflictError('The bill was compared with a purchase order. Its match decides.', { reason: 'ERP_BILL_STATEMENT_MATCHED', matchId: match.id });
    }
    return bill;
}

/** State, once per bill, that it is not for goods on an order. The same command answers with the statement it wrote. */
export async function stateErpBillNotForOrder(
    ctx: RequestContext, billId: string, input: ErpBillOrderStatementInput,
): Promise<{ statement: ErpBillOrderStatementView; replayed: boolean }> {
    await assertErpPerson(ctx, 'accounting_manage', 'ErpSupplierBill', billId);
    const commandId = assertErpCommandId(input.commandId);
    if (!(ERP_BILL_ORDER_STATEMENT_CODES as readonly string[]).includes(input.reasonCode)) {
        throw badRequest('Choose a reason from the list.', { reason: 'ERP_FIELD_INVALID', field: 'reasonCode' });
    }
    const note = cleanNote(input.reasonCode, input.note);
    const commandHash = erpFingerprint({ act: 'STATE_BILL_NOT_FOR_ORDER', billId, reasonCode: input.reasonCode, note, userId: ctx.userId });
    return runInTenantContext(ctx, async (db) => {
        // A repeated command waits for its first, whichever bill it names.
        await db.$executeRawUnsafe('SELECT pg_advisory_xact_lock(hashtext($1))', `erp-bill-statement:${ctx.tenantId}:${commandId}`);
        const prior = await db.erpBillOrderStatement.findFirst({ where: { tenantId: ctx.tenantId, commandId }, select: { ...statementSelect, commandHash: true } });
        if (prior) {
            const { commandHash: written, ...row } = prior;
            if (written !== commandHash) {
                throw new ConflictError('This command id was used for another statement.', { reason: 'ERP_BILL_STATEMENT_COMMAND_REUSED' });
            }
            return { statement: statementView(row), replayed: true };
        }
        const bill = await lockStatableBill(db, ctx, billId);
        const made = await statementOf(db, ctx, bill.id);
        if (made) {
            throw new ConflictError('It was already stated that this bill is not for an order.', { reason: 'ERP_BILL_STATEMENT_EXISTS', statementId: made.id });
        }
        const row = await db.erpBillOrderStatement.create({
            data: { tenantId: ctx.tenantId, billId: bill.id, reasonCode: input.reasonCode, orderStatementNote: note, statedByUserId: ctx.userId, commandId, commandHash },
            select: statementSelect,
        });
        await logEvent(db, ctx, {
            action: 'ERP_BILL_ORDER_STATED', entityType: 'ErpBillOrderStatement', entityId: row.id,
            detailsJson: {
                category: 'custom', event: 'erp_bill_order_stated', billId: bill.id, supplierId: bill.supplierId, reasonCode: row.reasonCode,
                needsSecondPerson: statementNeedsSecondPerson(row.reasonCode),
            },
        });
        return { statement: statementView(row), replayed: false };
    });
}

/** Confirm somebody else's statement that a bill is for goods nobody ordered, or for something else. */
export async function confirmErpBillOrderStatement(ctx: RequestContext, billId: string, input: { expectedVersion: number }): Promise<ErpBillOrderStatementView> {
    await assertErpInventoryPerson(ctx, 'approve', 'ErpBillOrderStatement', billId);
    return runInTenantContext(ctx, async (db) => {
        const named = isErpRecordId(billId) ? await statementOf(db, ctx, billId) : null;
        if (!named) throw notFound('Nothing was stated about this bill.');
        if (named.statedByUserId === ctx.userId) {
            await recordErpDenial(ctx, 'ErpBillOrderStatement', named.id, 'ERP_BILL_STATEMENT_SECOND_PERSON');
            throw forbidden('A statement is confirmed by a person who did not make it.', { reason: 'ERP_BILL_STATEMENT_SECOND_PERSON' });
        }
        const bill = await lockStatableBill(db, ctx, billId);
        const statement = (await statementOf(db, ctx, bill.id)) as StatementRow;
        if (statement.version !== input.expectedVersion) throw erpStaleVersion('bill statement', statementView(statement));
        if (statementStands(statement)) {
            throw new ConflictError('This statement does not wait for a second person.', { reason: 'ERP_BILL_STATEMENT_STATE' });
        }
        const moved = await db.erpBillOrderStatement.updateMany({
            where: { id: statement.id, tenantId: ctx.tenantId, version: statement.version, confirmedByUserId: null },
            data: { confirmedByUserId: ctx.userId, confirmedAt: new Date(), version: { increment: 1 } },
        });
        if (moved.count !== 1) throw erpStaleVersion('bill statement', await statementOf(db, ctx, bill.id));
        await logEvent(db, ctx, {
            action: 'ERP_BILL_ORDER_STATEMENT_CONFIRMED', entityType: 'ErpBillOrderStatement', entityId: statement.id,
            detailsJson: { category: 'custom', event: 'erp_bill_order_statement_confirmed', billId: bill.id, supplierId: bill.supplierId, reasonCode: statement.reasonCode },
        });
        return statementView((await statementOf(db, ctx, bill.id)) as StatementRow);
    });
}
