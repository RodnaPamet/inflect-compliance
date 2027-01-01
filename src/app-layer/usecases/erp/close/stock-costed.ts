/**
 * A month and its stock (Inflect Business P26.2): a month leaves OPEN only
 * when everything that moved in it, or before it, is valued and posted. The
 * database holds that for every writer; these say it in words, both when it
 * is seen first and when a movement recorded a moment ago makes the database
 * refuse.
 */
import type { PrismaTx } from '@/lib/db-context';
import { ConflictError } from '@/lib/errors/types';
import { stockIsLiveOn, stockIsNotCosted } from '../costing/month-stock';
import { journalTriggerReason } from '../journals';

const notCosted = () => new ConflictError('This month has stock that is not valued or not posted yet. Value the stock first.', { reason: 'ERP_STOCK_NOT_COSTED' });

export async function assertStockCostedInTx(db: PrismaTx, tenantId: string, bookId: string, endDay: string): Promise<void> {
    if (await stockIsNotCosted(db, tenantId, bookId, endDay)) throw notCosted();
}

/** The write that takes a period out of OPEN, its stock refusal worded. */
export async function leavingOpen<T>(write: () => PromiseLike<T>): Promise<T> {
    try {
        return await write();
    } catch (err) {
        if (journalTriggerReason(err) === 'ERP_STOCK_NOT_COSTED') throw notCosted();
        throw err;
    }
}

/** Nobody states a stock balance by hand for a month ERP keeps the stock value of. */
export async function assertStockIsStatedInTx(db: PrismaTx, tenantId: string, bookId: string, sourceCode: string, endDay: string): Promise<void> {
    if (sourceCode === 'INVENTORY' && await stockIsLiveOn(db, tenantId, bookId, endDay)) {
        throw new ConflictError('The stock value of this month comes from the warehouses in this book, so its balance is not stated by hand.', { reason: 'ERP_CLOSE_IMPORT_STOCK_LIVE' });
    }
}
