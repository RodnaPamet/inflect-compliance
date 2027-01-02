/**
 * Where an asset's cost comes from (Inflect Business P18.1): an approved and
 * posted supplier bill, a posted journal's line, or an opening record carried
 * in from earlier books.
 *
 * What is capitalised from one bill or journal line never exceeds what it put
 * on the account, over every asset that names it: a bill's net amount, with
 * the tax that may not be deducted once that is in its cost (СС 16 т. 4). The caller holds the book's lock,
 * so two approvals of the last euro are decided one after the other, and the
 * database holds the same limit.
 *
 * @module usecases/erp/assets/sources
 */
import type { RequestContext } from '@/app-layer/types';
import type { PrismaTx } from '@/lib/db-context';
import { badRequest, ConflictError, notFound } from '@/lib/errors/types';
import { dateAsDay } from '@/lib/erp/books';
import { ERP_BILL_TAX_SOURCE_SYSTEM, ERP_BILLS_SOURCE_SYSTEM } from '@/lib/erp/document-posting';
import { ERP_ASSETS_SOURCE_SYSTEM } from '@/lib/erp/close/contract';
import { ASSET_CURRENCY } from './support';

export const ASSET_SOURCE_KINDS = ['SUPPLIER_BILL', 'JOURNAL', 'OPENING'] as const;
export type AssetSourceKind = (typeof ASSET_SOURCE_KINDS)[number];

/** The states in which an asset uses up its source. */
export const CAPITALISED_STATUSES = ['PENDING_APPROVAL', 'ACTIVE', 'DISPOSED'] as const;

export interface AssetSource {
    kind: AssetSourceKind;
    billId: string | null;
    journalId: string | null;
    /** The account the purchase stands on; null for an opening record. */
    account: string | null;
}

export interface ResolvedSource {
    account: string;
    /** What the source put on that account. */
    netMinor: number;
    /** The day the purchase was posted. */
    postedOn: string;
}

const journalSelect = {
    id: true, status: true, currency: true, entryDate: true, reversesJournalId: true,
    reversals: { where: { status: { not: 'DISCARDED' as const } }, select: { id: true }, take: 1 },
    source: { select: { sourceSystem: true } },
} as const;

async function postedJournal(db: PrismaTx, ctx: RequestContext, bookId: string, journalId: string) {
    const journal = await db.erpJournal.findFirst({ where: { id: journalId, tenantId: ctx.tenantId, bookId }, select: journalSelect });
    if (!journal) throw notFound('Journal not found.');
    if (journal.status !== 'POSTED' || journal.reversesJournalId !== null || journal.reversals.length > 0) {
        throw new ConflictError('An asset is capitalised from a journal that is posted and not reversed.', { reason: 'ERP_ASSET_SOURCE_NOT_POSTED' });
    }
    if (journal.currency !== ASSET_CURRENCY) throw new ConflictError('An asset is capitalised from a journal in euro.', { reason: 'ERP_ASSET_SOURCE_CURRENCY' });
    return journal;
}

/** What a bill put on its cost account: its posting, and the tax moved there since. The database counts the same. */
async function billOnAccount(db: PrismaTx, ctx: RequestContext, bookId: string, billId: string, journalId: string, account: string): Promise<number> {
    const lines = await db.erpJournalLine.aggregate({
        where: {
            tenantId: ctx.tenantId, account: { code: account },
            journal: {
                bookId, status: 'POSTED', reversals: { none: { status: { not: 'DISCARDED' } } },
                OR: [{ id: journalId }, { source: { is: { sourceSystem: ERP_BILL_TAX_SOURCE_SYSTEM, sourceId: billId } } }],
            },
        },
        _sum: { debitMinor: true, creditMinor: true },
    });
    return (lines._sum.debitMinor ?? 0) - (lines._sum.creditMinor ?? 0);
}

/** The source as it stands now, or a refusal. Null for an opening record. */
export async function resolveAssetSource(db: PrismaTx, ctx: RequestContext, bookId: string, source: AssetSource): Promise<ResolvedSource | null> {
    if (source.kind === 'OPENING') return null;
    if (source.kind === 'SUPPLIER_BILL') {
        const bill = await db.erpSupplierBill.findFirst({
            where: { id: source.billId ?? '', tenantId: ctx.tenantId, bookId }, select: { status: true, journalId: true, netMinor: true, currency: true, expenseAccountCode: true },
        });
        if (!bill) throw notFound('Supplier bill not found.');
        if (bill.status !== 'APPROVED' || !bill.journalId || !bill.expenseAccountCode || bill.netMinor === null) {
            throw new ConflictError('An asset is capitalised from a bill that is approved and posted.', { reason: 'ERP_ASSET_SOURCE_NOT_POSTED' });
        }
        const journal = await postedJournal(db, ctx, bookId, bill.journalId);
        if (bill.currency !== ASSET_CURRENCY) throw new ConflictError('An asset is capitalised from a bill in euro.', { reason: 'ERP_ASSET_SOURCE_CURRENCY' });
        return { account: bill.expenseAccountCode, netMinor: await billOnAccount(db, ctx, bookId, source.billId ?? '', bill.journalId, bill.expenseAccountCode), postedOn: dateAsDay(journal.entryDate) };
    }
    const journal = await postedJournal(db, ctx, bookId, source.journalId ?? '');
    if (journal.source?.sourceSystem === ERP_BILLS_SOURCE_SYSTEM || journal.source?.sourceSystem === ERP_BILL_TAX_SOURCE_SYSTEM) throw new ConflictError('This journal is a supplier bill\'s. Capitalise from the bill.', { reason: 'ERP_ASSET_SOURCE_IS_A_BILL' });
    if (journal.source?.sourceSystem === ERP_ASSETS_SOURCE_SYSTEM) throw new ConflictError('This journal is the fixed-asset register\'s own.', { reason: 'ERP_ASSET_SOURCE_IS_OWN' });
    const lines = await db.erpJournalLine.aggregate({
        where: { tenantId: ctx.tenantId, journalId: journal.id, account: { code: source.account ?? '' } }, _sum: { debitMinor: true, creditMinor: true },
    });
    const netMinor = (lines._sum.debitMinor ?? 0) - (lines._sum.creditMinor ?? 0);
    if (!source.account || netMinor <= 0) throw badRequest('This journal has no debit on that account to capitalise.', { reason: 'ERP_ASSET_SOURCE_NO_AMOUNT', field: 'source' });
    return { account: source.account, netMinor, postedOn: dateAsDay(journal.entryDate) };
}

/** Refuse a cost that, with every other asset of the source, is more than its net. */
export async function assertWithinSource(db: PrismaTx, ctx: RequestContext, bookId: string, source: AssetSource, resolved: ResolvedSource | null, costMinor: number, exceptAssetId?: string): Promise<void> {
    if (!resolved) return;
    const used = await db.fixedAsset.aggregate({
        where: {
            tenantId: ctx.tenantId, bookId, assetStatus: { in: [...CAPITALISED_STATUSES] }, ...(exceptAssetId ? { id: { not: exceptAssetId } } : {}),
            ...(source.kind === 'SUPPLIER_BILL' ? { sourceBillId: source.billId } : { sourceKind: 'JOURNAL', sourceJournalId: source.journalId, sourceAccount: source.account }),
        },
        _sum: { costMinor: true },
    });
    const remainingMinor = resolved.netMinor - (used._sum.costMinor ?? 0);
    if (costMinor > remainingMinor) {
        throw new ConflictError('This is more than what is left to capitalise from the source.', { reason: 'ERP_ASSET_ABOVE_SOURCE', netMinor: String(resolved.netMinor), remainingMinor: String(remainingMinor) });
    }
}
