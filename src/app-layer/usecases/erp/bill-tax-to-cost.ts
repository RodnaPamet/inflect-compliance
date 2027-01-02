/**
 * Moving the part of a posted bill's VAT that no return may take to the cost
 * of what was bought (docs/reasoning/ROADMAP.md, F4).
 *
 * The law: tax that may not be deducted is part of the purchase price (СС 16
 * т. 4, СС 2 т. 5.1, where ЗСч чл. 24 ал. 2 points), what is posted is put
 * right by a correcting entry (ЗСч чл. 11 ал. 1 т. 4), and it belongs to the
 * period of the purchase (чл. 26 ал. 1 т. 4). So the entry stands on the
 * bill's own day while its month is open, and on the first day of the first
 * open month after it otherwise. Read in the law; no accountant confirmed it.
 *
 * One journal through P15's posting service: the cost account is debited, the
 * bill's own VAT account credited. The amount is never typed: it is worked out
 * under the book's lock from what the bill has on the account and what its
 * return takes (`bill-tax.ts`, which the month's close reads too). Nothing
 * here touches a return, the supplier's balance or the bill.
 *
 * A person posts (`erp.accounting_manage`): an API key, an agent or a job is
 * refused. An entry on a restricted account stays a draft for a second person,
 * as P15 decides. It is undone by its reversal, and may then be made again.
 *
 * @module usecases/erp/bill-tax-to-cost
 */
import type { RequestContext } from '@/app-layer/types';
import { runInTenantContext, type PrismaTx } from '@/lib/db-context';
import { badRequest, ConflictError, notFound } from '@/lib/errors/types';
import { dateAsDay } from '@/lib/erp/books';
import { ERP_BILL_TAX_SOURCE_SYSTEM, ERP_BILLS_SOURCE_SYSTEM } from '@/lib/erp/document-posting';
import { minorAsText, normaliseAccountCode } from '@/lib/erp/ledger';
import { postedBillTaxInTx, standingOfBillTax, taxKeptByAssetsInTx, taxOfBills } from './bill-tax';
import { postErpSourceEvent } from './journals';
import { assertErp, assertErpPerson, isErpRecordId } from './policy';

export const ERP_TAX_TO_COST_EFFECT = 'TAX_TO_COST';

/** What may be done about a bill's tax now, for the bill's page. */
export type ErpBillTaxToCost =
    /** Not posted, nothing on a VAT account, or all of it claimed. */
    | { state: 'NOTHING' }
    /** No return reports the bill yet, or a decision about it waits. */
    | { state: 'UNDECIDED' }
    /** Part of it may be deducted, and the year's share is not recorded. */
    | { state: 'SHARE_MISSING' }
    /** No month from the bill's own on is open. */
    | { state: 'NO_OPEN_MONTH' }
    | { state: 'READY'; amountMinor: number; currency: string; entryDate: string; ownMonth: boolean; costAccountCode: string; vatAccountCode: string }
    /** Done: the entry, and whether a second person still has to post it. */
    | { state: 'MOVED' | 'WAITS_FOR_SECOND_PERSON'; journalId: string; amountMinor: number; currency: string }
    /** The bill was decided otherwise since. The entry is taken back first, unless a fixed asset carries it. */
    | { state: 'MOVED_OTHERWISE' | 'KEPT_BY_ASSET'; journalId: string; amountMinor: number; currency: string };

interface BillRow { id: string; bookId: string; billNumber: string | null; documentDay: Date | null; expenseAccountCode: string | null }

async function readBill(db: PrismaTx, ctx: RequestContext, billId: string): Promise<BillRow> {
    const bill = isErpRecordId(billId)
        ? await db.erpSupplierBill.findFirst({ where: { id: billId, tenantId: ctx.tenantId }, select: { id: true, bookId: true, billNumber: true, documentDay: true, expenseAccountCode: true } })
        : null;
    if (!bill) throw notFound('Supplier bill not found.');
    return bill;
}

async function readStateInTx(db: PrismaTx, ctx: RequestContext, bill: BillRow): Promise<ErpBillTaxToCost> {
    const scope = { tenantId: ctx.tenantId, bookId: bill.bookId };
    const [posted] = await postedBillTaxInTx(db, scope, { billIds: [bill.id] });
    if (!posted || !posted.vatAccountCode || !bill.expenseAccountCode) return { state: 'NOTHING' };
    const own = await db.erpFiscalPeriod.findFirst({ where: { id: posted.periodId, tenantId: ctx.tenantId }, select: { periodCode: true, status: true, currency: true, startsOn: true } });
    if (!own) return { state: 'NOTHING' };
    const done = posted.move && { journalId: posted.move.journalId, amountMinor: Number(posted.move.movedMinor), currency: own.currency };
    if (done && posted.move?.status === 'DRAFT') return { state: 'WAITS_FOR_SECOND_PERSON', ...done };
    const [tax] = await taxOfBills(db, scope, [bill.id]);
    if (!tax && !done) return { state: 'UNDECIDED' };
    const standing = tax ? standingOfBillTax(posted, tax) : { state: 'MOVED_OTHERWISE' as const };
    if (done) {
        if (standing.state === 'SETTLED') return { state: 'MOVED', ...done };
        return { state: (await taxKeptByAssetsInTx(db, scope, [bill.id])).has(bill.id) ? 'KEPT_BY_ASSET' : 'MOVED_OTHERWISE', ...done };
    }
    if (standing.state !== 'LEFT') return { state: 'NOTHING' };
    if (standing.leftMinor === null) return { state: 'SHARE_MISSING' };
    // The bill's own month while it is open, else the first open month after it. Never before an earlier entry was taken
    // back: until then the books hold that one.
    const undone = await db.erpFiscalPeriod.findFirst({
        where: { ...scope, journals: { some: { status: 'POSTED', reverses: { is: { source: { is: { sourceSystem: ERP_BILL_TAX_SOURCE_SYSTEM, sourceId: bill.id } } } } } } },
        orderBy: { periodCode: 'desc' }, select: { periodCode: true },
    });
    const from = undone && undone.periodCode > own.periodCode ? undone.periodCode : own.periodCode;
    const open = own.status === 'OPEN' && from === own.periodCode ? own : await db.erpFiscalPeriod.findFirst({
        where: { ...scope, status: 'OPEN', periodCode: { gte: from } }, orderBy: { periodCode: 'asc' }, select: { periodCode: true, status: true, currency: true, startsOn: true },
    });
    if (!open || open.currency !== own.currency) return { state: 'NO_OPEN_MONTH' };
    const ownMonth = open.periodCode === own.periodCode;
    return {
        state: 'READY', amountMinor: Number(standing.leftMinor), currency: open.currency, ownMonth, entryDate: dateAsDay(ownMonth ? posted.entryDate : open.startsOn),
        costAccountCode: bill.expenseAccountCode, vatAccountCode: posted.vatAccountCode,
    };
}

/** Whether part of this bill's VAT belongs to its cost, and what stands in the way. */
export async function getErpBillTaxToCost(ctx: RequestContext, billId: string): Promise<ErpBillTaxToCost> {
    await assertErp(ctx, 'view', 'ErpSupplierBill', billId);
    return runInTenantContext(ctx, async (db) => readStateInTx(db, ctx, await readBill(db, ctx, billId)));
}

/** Why nothing is posted for a bill that stands like this. */
function refusalOf(state: Exclude<ErpBillTaxToCost['state'], 'READY'>): ConflictError {
    switch (state) {
        case 'NOTHING': return new ConflictError('This bill has no VAT left to move. Either it is not in the ledger, or a return takes all of it.', { reason: 'ERP_TAX_TO_COST_NOTHING' });
        case 'UNDECIDED': return new ConflictError('Decide first how this bill goes into a VAT return.', { reason: 'ERP_TAX_TO_COST_UNDECIDED' });
        case 'SHARE_MISSING': return new ConflictError('Record the year\'s share of VAT you may deduct first.', { reason: 'ERP_TAX_TO_COST_SHARE_MISSING' });
        case 'NO_OPEN_MONTH': return new ConflictError('No month from this bill\'s own on is open in the books.', { reason: 'ERP_TAX_TO_COST_NO_OPEN_MONTH' });
        case 'MOVED': return new ConflictError('The VAT of this bill is in the cost already.', { reason: 'ERP_TAX_TO_COST_MADE' });
        case 'WAITS_FOR_SECOND_PERSON': return new ConflictError('The entry for this bill is written and waits for a second person.', { reason: 'ERP_TAX_TO_COST_MADE' });
        case 'MOVED_OTHERWISE': return new ConflictError('The VAT of this bill was moved before it was decided otherwise. Reverse that entry first.', { reason: 'ERP_TAX_TO_COST_TAKE_BACK' });
        case 'KEPT_BY_ASSET': return new ConflictError('A fixed asset carries this VAT in its cost, so it stays there.', { reason: 'ERP_TAX_TO_COST_IN_ASSET' });
    }
}

export interface ErpTaxToCostInput {
    /** The amount on the person's screen. Another one is a 409 with the new figures. */
    expectedAmountMinor: number;
    /** Where the cost goes; the bill's own cost account when absent. */
    costAccount?: string | null;
}

/**
 * Write the entry. Asked again with the same answer, also by a second click
 * that arrives at the same time, it returns the entry already written.
 */
export async function moveErpBillTaxToCost(ctx: RequestContext, billId: string, input: ErpTaxToCostInput) {
    await assertErpPerson(ctx, 'accounting_manage', 'ErpSupplierBill', billId);
    const named = input.costAccount ? normaliseAccountCode(input.costAccount) : null;
    if (input.costAccount && !named) throw badRequest('An account code is digits with up to two dotted parts.', { reason: 'ERP_FIELD_INVALID', field: 'costAccount' });

    const { bill, now, earlier } = await runInTenantContext(ctx, async (db) => {
        const b = await readBill(db, ctx, billId);
        return {
            bill: b, now: await readStateInTx(db, ctx, b),
            earlier: await db.erpSourceEvent.findMany({
                where: { tenantId: ctx.tenantId, bookId: b.bookId, sourceSystem: ERP_BILL_TAX_SOURCE_SYSTEM, sourceId: b.id },
                orderBy: { revision: 'desc' }, take: 1, select: { revision: true, journalId: true },
            }),
        };
    });
    const cost = named ?? bill.expenseAccountCode;
    if ((now.state === 'MOVED' || now.state === 'WAITS_FOR_SECOND_PERSON') && now.amountMinor === input.expectedAmountMinor) {
        const same = await runInTenantContext(ctx, (db) => db.erpJournalLine.findFirst({
            where: { tenantId: ctx.tenantId, journalId: now.journalId, debitMinor: now.amountMinor, account: { code: cost ?? '' } }, select: { id: true },
        }));
        if (same) return { journalId: now.journalId, amountMinor: now.amountMinor, posted: now.state === 'MOVED', replayed: true };
    }
    assertReady(now, input.expectedAmountMinor);
    await assertCostAccount(ctx, bill.bookId, cost as string);

    const revision = (earlier[0]?.revision ?? 0) + 1;
    const amount = minorAsText(now.amountMinor);
    const documentRef = bill.billNumber ?? undefined;
    const journal = await postErpSourceEvent(ctx, bill.bookId, {
        eventId: `erp_bill_tax:${bill.id}:${revision}`, sourceSystem: ERP_BILL_TAX_SOURCE_SYSTEM, documentType: 'SUPPLIER_BILL', sourceId: bill.id, revision,
        effectType: ERP_TAX_TO_COST_EFFECT, subledger: 'VAT', entryDate: now.entryDate, documentDate: bill.documentDay ? dateAsDay(bill.documentDay) : now.entryDate,
        memo: `VAT of supplier bill ${bill.billNumber} to cost`,
        lines: [
            { accountCode: cost as string, side: 'DEBIT', amount, documentRef },
            { accountCode: now.vatAccountCode, side: 'CREDIT', amount, documentRef },
        ],
        // The bill, its decision or its month may have moved since: everything is asked again under the book's lock.
        precondition: async (db) => {
            const held = await readStateInTx(db, ctx, bill);
            assertReady(held, now.amountMinor);
            if (held.entryDate !== now.entryDate) changed(held);
            await assertBillStays(db, ctx, bill);
        },
    });
    return { journalId: journal.id, amountMinor: now.amountMinor, posted: journal.status === 'POSTED', replayed: journal.replayed };
}

function changed(now: Extract<ErpBillTaxToCost, { state: 'READY' }>): never {
    throw new ConflictError('The figures changed meanwhile. Look at them again.', { reason: 'ERP_TAX_TO_COST_CHANGED', amountMinor: now.amountMinor, entryDate: now.entryDate });
}

function assertReady(now: ErpBillTaxToCost, expectedAmountMinor: number): asserts now is Extract<ErpBillTaxToCost, { state: 'READY' }> {
    if (now.state !== 'READY') throw refusalOf(now.state);
    if (now.amountMinor !== expectedAmountMinor) changed(now);
}

/** An account a cost may stand on: one that takes entries, and that no subledger keeps. */
async function assertCostAccount(ctx: RequestContext, bookId: string, code: string): Promise<void> {
    const account = await runInTenantContext(ctx, (db) => db.erpAccount.findFirst({ where: { tenantId: ctx.tenantId, bookId, code }, select: { controlKind: true } }));
    if (!account) throw badRequest('That account is not in this book.', { reason: 'ERP_ACCOUNT_UNKNOWN', field: 'costAccount', accountCode: code });
    if (account.controlKind !== 'NONE') {
        throw new ConflictError('That account cannot take this part of the posting.', { reason: 'ERP_POSTING_ACCOUNT_ROLE', field: 'costAccount', accountCode: code, expected: 'NONE' });
    }
}

/** A bill whose own posting is on its way out takes no entry: its reversal would leave this one behind. */
async function assertBillStays(db: PrismaTx, ctx: RequestContext, bill: BillRow): Promise<void> {
    const leaving = await db.erpJournal.findFirst({
        where: { tenantId: ctx.tenantId, bookId: bill.bookId, status: { not: 'DISCARDED' }, reverses: { is: { source: { is: { sourceSystem: ERP_BILLS_SOURCE_SYSTEM, sourceId: bill.id } } } } },
        orderBy: { createdAt: 'desc' }, select: { status: true },
    });
    if (leaving?.status === 'DRAFT') throw new ConflictError('This bill\'s entry is being reversed. Finish or discard that first.', { reason: 'ERP_TAX_TO_COST_BILL_REVERSED' });
}
