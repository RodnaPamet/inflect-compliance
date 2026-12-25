/**
 * Posted journals as transactions and as payments (Inflect Business P19).
 *
 * There is no table of payments yet, so a payment is what the ledger shows:
 * a journal that moves money and settles a customer, a supplier or a tax.
 * Money moved between our own accounts is not one, and whatever else moved
 * money is reported by its journal number rather than guessed at.
 */
import type { PrismaTx } from '@/lib/db-context';
import { dateAsDay, dayAsDate } from '@/lib/erp/books';
import { saftPartyPair } from '@/lib/erp/saft/identification';
import type { SaftPayment, SaftPaymentLine, SaftStated, SaftTransaction } from '@/lib/erp/saft/records';
import { sofiaDay } from '../../tax-support';
import { isBankAccount, isPartyAccount, nraAccountOf, type SaftCompany } from '../company';
import { loadSaftParties, type SaftParty } from './parties';

export const JOURNAL_PAGE = 500;
/** One step reads at most about this many lines, so it stays well inside its time. */
const LINE_PAGE = 2_500;
/** What a line says when its journal keeps no text, or one not everybody may read. */
const NEUTRAL_TEXT = 'Счетоводна операция';

export interface SaftJournal {
    readonly number: number;
    readonly documentDay: string;
    readonly entryDay: string;
    readonly enteredDay: string;
    readonly text: string;
    readonly lines: ReadonlyArray<{
        readonly lineNo: number; readonly accountId: string; readonly debitMinor: number; readonly creditMinor: number;
        readonly customerId: string | null; readonly supplierId: string | null; readonly documentRef: string | null; readonly text: string;
        /** The amount in the source's own currency, when that is not the book's. */
        readonly stated: SaftStated | null;
    }>;
}

/** What a ledger line says in its own currency; nothing when that is the book's. */
export const statedOf = (c: SaftCompany, l: { readonly lineCurrency: string; readonly amountMinor: number; readonly rate: string }): SaftStated | null =>
    (l.lineCurrency === c.currency ? null : { currency: l.lineCurrency, amountMinor: l.amountMinor, rate: l.rate });

/** A page of the period's journals by number. With `touching`, only those with a line on one of the accounts. */
export async function loadJournals(db: PrismaTx, c: SaftCompany, after: number, touching?: readonly string[]): Promise<{ journals: SaftJournal[]; next: number | null }> {
    const heads = await db.erpJournal.findMany({
        where: {
            tenantId: c.tenantId, bookId: c.book.id, status: 'POSTED', number: { gt: after }, entryDate: { gte: dayAsDate(c.startsOn), lte: dayAsDate(c.endsOn) },
            ...(touching ? { lines: { some: { accountId: { in: [...touching] } } } } : {}),
        },
        orderBy: { number: 'asc' }, take: JOURNAL_PAGE + 1,
        select: { id: true, number: true, documentDate: true, entryDate: true, createdAt: true, memo: true, restricted: true, lineCount: true },
    });
    let [count, lines] = [0, 0];
    while (count < Math.min(heads.length, JOURNAL_PAGE) && (count === 0 || lines + heads[count].lineCount <= LINE_PAGE)) lines += heads[count++].lineCount;
    const taken = heads.slice(0, count);
    const rows = await db.erpJournalLine.findMany({
        where: { tenantId: c.tenantId, journalId: { in: taken.map((j) => j.id) } }, orderBy: [{ journalId: 'asc' }, { lineNo: 'asc' }], take: lines + 1,
        select: { journalId: true, lineNo: true, accountId: true, debitMinor: true, creditMinor: true, customerId: true, supplierId: true, documentRef: true, memo: true, amountMinor: true, lineCurrency: true, rate: true },
    });
    const linesOf = new Map<string, typeof rows>();
    for (const row of rows) linesOf.set(row.journalId, [...(linesOf.get(row.journalId) ?? []), row]);
    const journals = taken.map((j): SaftJournal => {
        const text = j.restricted ? NEUTRAL_TEXT : j.memo?.trim() || NEUTRAL_TEXT;
        return {
            number: j.number as number, documentDay: dateAsDay(j.documentDate), entryDay: dateAsDay(j.entryDate), enteredDay: sofiaDay(j.createdAt), text,
            lines: (linesOf.get(j.id) ?? []).map((l) => ({
                lineNo: l.lineNo, accountId: l.accountId, debitMinor: l.debitMinor, creditMinor: l.creditMinor, customerId: l.customerId, supplierId: l.supplierId,
                documentRef: l.documentRef?.trim() || null, text: j.restricted ? NEUTRAL_TEXT : l.memo?.trim() || text, stated: statedOf(c, l),
            })),
        };
    });
    return { journals, next: heads.length > count ? journals[journals.length - 1].number : null };
}

export interface PartiesById { readonly customers: ReadonlyMap<string, SaftParty>; readonly suppliers: ReadonlyMap<string, SaftParty> }

export async function partiesOfJournals(db: PrismaTx, c: SaftCompany, journals: readonly SaftJournal[]): Promise<PartiesById> {
    const lines = journals.flatMap((j) => j.lines);
    return {
        customers: await loadSaftParties(db, c, 'CUSTOMER', lines.flatMap((l) => l.customerId ?? [])),
        suppliers: await loadSaftParties(db, c, 'SUPPLIER', lines.flatMap((l) => l.supplierId ?? [])),
    };
}

const onlyOne = (ids: ReadonlyArray<string | null>): { id: string | null; several: boolean } => {
    const found = new Set(ids.filter((id): id is string => id !== null));
    return { id: found.size === 1 ? [...found][0] : null, several: found.size > 1 };
};
const customerOf = (parties: PartiesById, id: string | null) => (id === null ? null : parties.customers.get(id)?.id ?? null);
const supplierOf = (parties: PartiesById, id: string | null) => (id === null ? null : parties.suppliers.get(id)?.id ?? null);

export function toTransaction(c: SaftCompany, j: SaftJournal, parties: PartiesById): SaftTransaction {
    const customer = onlyOne(j.lines.map((l) => l.customerId));
    const supplier = onlyOne(j.lines.map((l) => l.supplierId));
    // Several parties in one entry belong to none of them at the top, so the entry names the company itself.
    const head = customer.several || supplier.several ? saftPartyPair(c.ownId, null, null) : saftPartyPair(c.ownId, customerOf(parties, customer.id), supplierOf(parties, supplier.id));
    return {
        id: String(j.number), documentDay: j.documentDay, text: j.text, enteredDay: j.enteredDay, postedDay: j.entryDay, ...head,
        lines: j.lines.map((l) => {
            const account = c.accounts.get(l.accountId);
            const named = l.customerId !== null || l.supplierId !== null;
            return {
                recordId: String(l.lineNo), accountId: nraAccountOf(c, account), ownCode: account?.code ?? '', documentRef: l.documentRef,
                ...(named ? saftPartyPair(c.ownId, customerOf(parties, l.customerId), supplierOf(parties, l.supplierId)) : head),
                text: l.text, side: l.debitMinor !== 0 ? 'DEBIT' as const : 'CREDIT' as const, amountMinor: l.debitMinor !== 0 ? l.debitMinor : l.creditMinor, stated: l.stated,
            };
        }),
    };
}

/** The accounts money stands on. */
export const bankAccountIds = (c: SaftCompany): string[] => [...c.accounts.values()].filter(isBankAccount).map((a) => a.id);

/** The payment a journal records, or null when it records none. What moved money for another reason is reported. */
export function toPayment(c: SaftCompany, j: SaftJournal, parties: PartiesById): SaftPayment | null {
    const others = j.lines.filter((l) => !isBankAccount(c.accounts.get(l.accountId)));
    if (others.length === 0) return null;
    const lines = others.flatMap((l): SaftPaymentLine[] => {
        const account = c.accounts.get(l.accountId);
        const party = isPartyAccount(account) && (l.customerId !== null || l.supplierId !== null);
        // Money to or from the tax office is ours on both sides, as НАП answers it.
        const tax = /^45/.test(account?.nra ?? '');
        if (!party && !tax) return [];
        const pair = party ? saftPartyPair(c.ownId, customerOf(parties, l.customerId), supplierOf(parties, l.supplierId)) : saftPartyPair(c.ownId, null, null);
        return [{ documentRef: l.documentRef, accountId: nraAccountOf(c, account), ...pair, incoming: l.creditMinor !== 0, amountMinor: l.creditMinor !== 0 ? l.creditMinor : l.debitMinor, stated: l.stated }];
    });
    if (lines.length < others.length) c.findings.warn('PAYMENT_NOT_CLASSIFIED', `journal ${j.number}`);
    if (lines.length === 0) return null;
    const cash = j.lines.every((l) => !isBankAccount(c.accounts.get(l.accountId)) || /^50[12]$/.test(c.accounts.get(l.accountId)?.nra ?? ''));
    return { number: String(j.number), day: j.documentDay, way: cash ? 'CASH' : 'BANK', text: j.text, lines };
}
