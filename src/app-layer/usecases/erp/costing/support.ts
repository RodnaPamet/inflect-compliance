/**
 * What the stock-costing usecases share (Inflect Business P26.1): the
 * transaction they run in, the book's lock, cleaning what a person typed, and
 * the accounts a stock value is kept on.
 *
 * One lock serves all of it, the book's own (`erp-book:<id>`), so valuing
 * stock, closing a month and posting a journal in the same books never cross.
 * It is taken before any stock lock.
 *
 * @module usecases/erp/costing/support
 */
import type { AuditEventDetails } from '@/app-layer/events/audit';
import type { RequestContext } from '@/app-layer/types';
import { runInTenantContext, type PrismaTx } from '@/lib/db-context';
import { badRequest, ConflictError, forbidden, notFound } from '@/lib/errors/types';
import { sanitizePlainText } from '@/lib/security/sanitize';
import { isCalendarDay } from '@/lib/erp/books';
import { normaliseAccountCode } from '@/lib/erp/ledger';
import { ERP_STOCK_COSTING_ACTIVE, ERP_STOCK_EXPORT_ACTIVE } from '@/lib/erp/costing-brake';
import { journalTriggerReason } from '../journals';
import { isErpRecordId, recordErpDenial } from '../policy';
import { lockTaxBook } from '../tax-support';

export const ERP_COSTING_TX_TIMEOUT_MS = 60_000;
/** The currency stock is valued in: it is valued from the euro on. */
export const COSTING_CURRENCY = 'EUR';

/** Why a policy, a stated cost or an export was closed without taking effect. */
export const COSTING_CLOSED_CODES = ['ENTERED_IN_ERROR', 'WRONG_AMOUNT', 'WRONG_ACCOUNT', 'WRONG_METHOD', 'WRONG_DATE', 'MISSING_EVIDENCE', 'OUT_OF_DATE', 'NO_LONGER_NEEDED'] as const;
export type CostingClosedCode = (typeof COSTING_CLOSED_CODES)[number];

export function audit(event: string, details: Record<string, unknown>): AuditEventDetails {
    return { category: 'custom', event, ...details };
}

export function assertCostingActive(): void {
    if (!ERP_STOCK_COSTING_ACTIVE) throw new ConflictError('Valuing stock is paused.', { reason: 'ERP_STOCK_COSTING_PAUSED' });
}

export function assertStockExportActive(): void {
    if (!ERP_STOCK_EXPORT_ACTIVE) throw new ConflictError('Exporting stock evidence is paused.', { reason: 'ERP_STOCK_EXPORT_PAUSED' });
}

/** The database's refusal of a costing write as the caller's error, else the error itself. */
export function rethrowCostingGuard(err: unknown): never {
    const reason = journalTriggerReason(err);
    switch (reason) {
        case 'ERP_COST_ITEM_VALUED':
            throw new ConflictError('This item has been valued, so it keeps its cost class.', { reason });
        case 'ERP_COST_TRANSFER_OPEN':
            throw new ConflictError('Goods are on their way to or from this warehouse. Finish the transfer first.', { reason });
        case 'ERP_COST_PERIOD':
            throw new ConflictError('No month is open to book this in.', { reason });
        case 'ERP_COST_NEGATIVE':
            throw new ConflictError('Stock is never worth less than nothing.', { reason });
        case 'ERP_CLOSE_SELF_APPROVAL':
            throw new ConflictError('Somebody else approves what you prepared.', { reason });
        case 'ERP_COST_FIXED':
        case 'ERP_COST_DECISION':
        case 'ERP_COST_BOOK':
        case 'ERP_COST_START':
        case 'ERP_COST_STATE':
        case 'ERP_COST_DERIVED':
        case 'ERP_COST_POOL':
        case 'ERP_COST_ENTRY_ORDER':
        case 'ERP_COST_BATCH':
        case 'ERP_COST_POLICY':
        case 'ERP_COST_EVENT':
        case 'ERP_COST_OPENING':
        case 'ERP_COST_ADJUSTMENT':
        case 'ERP_COST_LAYER':
        case 'ERP_COST_LAYERS':
        case 'ERP_COST_UNBALANCED':
        case 'ERP_COST_HOLD':
        case 'ERP_EXPORT_STEP':
        case 'ERP_EXPORT_FIXED':
        case 'ERP_EXPORT_REVISION':
        case 'ERP_EXPORT_INCOMPLETE':
            throw new ConflictError('The stock value rules refused this.', { reason });
        default:
            throw err;
    }
}

/** A tenant transaction for costing work, whose refusals, a commit's included, are the caller's errors. */
export async function runCostingTx<T>(ctx: RequestContext, work: (db: PrismaTx) => Promise<T>): Promise<T> {
    try {
        return await runInTenantContext(ctx, work, { timeout: ERP_COSTING_TX_TIMEOUT_MS });
    } catch (err) {
        rethrowCostingGuard(err);
    }
}

const bookSelect = { id: true, code: true, entityLabel: true, timeZone: true, status: true } as const;

/** The book, whatever its status. */
export async function readCostingBook(db: PrismaTx, ctx: RequestContext, bookId: string) {
    if (!isErpRecordId(bookId)) throw notFound('Book not found.');
    const book = await db.erpBook.findFirst({ where: { id: bookId, tenantId: ctx.tenantId }, select: bookSelect });
    if (!book) throw notFound('Book not found.');
    return book;
}

/** The book, open and locked for the rest of the transaction. */
export async function lockCostingBook(db: PrismaTx, ctx: RequestContext, bookId: string) {
    await readCostingBook(db, ctx, bookId);
    await lockTaxBook(db, bookId);
    const book = await readCostingBook(db, ctx, bookId);
    if (book.status !== 'OPEN') throw new ConflictError('This book is archived.', { reason: 'ERP_BOOK_ARCHIVED' });
    return book;
}

/** A moment's calendar day where the book is kept. */
export function dayInZone(at: Date, timeZone: string): string {
    return new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(at);
}

export function cleanCostingDay(value: unknown, field: string): string {
    if (!isCalendarDay(value)) throw badRequest('A day is a real date written YYYY-MM-DD.', { reason: 'ERP_FIELD_INVALID', field });
    return value;
}

export function cleanCostingLabel(raw: unknown, field = 'label'): string {
    const label = sanitizePlainText(typeof raw === 'string' ? raw : '').trim();
    if (label.length < 1 || label.length > 120) throw badRequest('A name is 1 to 120 characters.', { reason: 'ERP_FIELD_INVALID', field });
    return label;
}

export function cleanCostingAccount(value: unknown, field: string): string {
    const code = normaliseAccountCode(value);
    if (!code) throw badRequest('An account code is digits with up to two dotted parts.', { reason: 'ERP_FIELD_INVALID', field });
    return code;
}

/** What a stated cost may be booked against: an open posting account that no subledger keeps and that asks for nothing. */
export async function assertCostingAccounts(
    db: PrismaTx, ctx: RequestContext, bookId: string, wanted: ReadonlyArray<{ field: string; code: string; keeps?: 'INVENTORY'; mayKeep?: 'INVENTORY' }>,
): Promise<void> {
    const rows = await db.erpAccount.findMany({
        where: { tenantId: ctx.tenantId, bookId, code: { in: [...new Set(wanted.map((w) => w.code))] } },
        select: { code: true, kind: true, controlKind: true, restricted: true, requiredDimensions: true, effectiveTo: true }, take: wanted.length,
    });
    const byCode = new Map(rows.map((r) => [r.code, r]));
    for (const { field, code, keeps, mayKeep } of wanted) {
        const a = byCode.get(code);
        if (!a) throw badRequest('This account is not in the book\'s chart.', { reason: 'ERP_COST_ACCOUNT_UNKNOWN', field, accountCode: code });
        if (keeps && a.controlKind !== keeps) {
            throw badRequest('Stock is kept on an account whose control kind is stock.', { reason: 'ERP_COST_ACCOUNT_REFUSED', field, accountCode: code });
        }
        if (a.kind !== 'POSTING' || a.restricted || a.effectiveTo !== null || (!keeps && a.controlKind !== 'NONE' && a.controlKind !== mayKeep)) {
            throw badRequest('This is not an open posting account that costing may use.', { reason: 'ERP_COST_ACCOUNT_REFUSED', field, accountCode: code });
        }
        if (a.requiredDimensions.length > 0) {
            throw badRequest('This account asks for a dimension the stock journals do not carry.', { reason: 'ERP_COST_ACCOUNT_DIMENSION', field, accountCode: code });
        }
    }
}

/** Two people by default: the refusal is on the record. */
export async function refuseOwnApproval(ctx: RequestContext, entity: string, id: string): Promise<never> {
    await recordErpDenial(ctx, entity, id, 'ERP_COST_SELF_APPROVAL');
    throw forbidden('Somebody else approves what you prepared.', { reason: 'ERP_COST_SELF_APPROVAL' });
}
