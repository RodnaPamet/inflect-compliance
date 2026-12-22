/**
 * Sales documents and supplier bills in a SAF-T file (Inflect Business P19).
 *
 * The month's documents are those whose entry stands in the month's ledger:
 * НАП requires every document to name a transaction of the same file, so a
 * document cannot stand in a month its entry does not. One the VAT return
 * reports in another month is therefore named in a finding with its figures
 * and never moved. The tax code comes from the VAT decision about each line,
 * never from its rate.
 */
import type { PrismaTx } from '@/lib/db-context';
import { Prisma } from '@prisma/client';
import { dateAsDay } from '@/lib/erp/books';
import { erpNameKey } from '@/lib/erp/normalize';
import { SAFT_PIECE, type SaftInvoiceType } from '@/lib/erp/saft/codes';
import { NO_TAX_CODE } from '@/lib/erp/saft/codes-tax';
import { saftVatKey, SELF_ASSESSED } from '@/lib/erp/saft/mappings';
import { isSaftCurrency } from '@/lib/erp/saft/currencies';
import type { SaftInvoice, SaftInvoiceLine, SaftStated } from '@/lib/erp/saft/records';
import type { TaxLine } from '@/lib/erp/vat/registers';
import { vatOf } from '@/lib/erp/routing';
import { nraAccountOf, type SaftCompany } from '../company';
import { convertDocument, type BookedDocument } from './document-amounts';
import { loadSaftParties } from './parties';
import type { PartySide } from './ledger-sums';

export const DOCUMENT_PAGE = 250;
const TYPES = { INVOICE: '01', DEBIT_NOTE: '02', CREDIT_NOTE: '03' } as const;
const SUPPLY_TEXT = 'Доставка';
const PROTOCOL_TEXT = 'Самоначисляване на данък';

/** The two registers; the sales one also holds the protocols for tax the company charges itself. */
export type DocumentRun = 'SALES' | 'PROTOCOLS' | 'PURCHASES';

export interface SaftDocument {
    readonly sourceId: string;
    readonly invoice: SaftInvoice;
    /** The month the VAT return reports it in; null when no return does. */
    readonly vatPeriod: string | null;
    /** The items its lines name. */
    readonly itemIds: readonly string[];
    readonly unnamedLines: number;
    /** Whether the document is in the book's own currency, so its registered net can be compared as it stands. */
    readonly ownCurrency: boolean;
    /** What the customer owes or the supplier is owed for it, in euro: its lines and the tax it charges itself. */
    readonly dueMinor: number;
}

interface Stood { readonly id: string; readonly journalId: string; readonly number: number }

async function postedPage(db: PrismaTx, c: SaftCompany, run: DocumentRun, after: number): Promise<Stood[]> {
    const table = run === 'SALES' ? Prisma.sql`"ErpSalesDocument"` : Prisma.sql`"ErpSupplierBill"`;
    return db.$queryRaw<Stood[]>`
        SELECT d."id", j."id" AS "journalId", j."number" FROM ${table} d
          JOIN "ErpJournal" j ON j."id" = d."journalId" AND j."tenantId" = ${c.tenantId} AND j."status" = 'POSTED'
         WHERE d."tenantId" = ${c.tenantId} AND d."bookId" = ${c.book.id} AND j."entryDate" BETWEEN ${c.startsOn}::date AND ${c.endsOn}::date AND j."number" > ${after}
         ORDER BY j."number" LIMIT ${DOCUMENT_PAGE + 1}`;
}

interface Doc {
    readonly id: string;
    readonly journalNumber: number;
    readonly journalId: string;
    readonly partyId: string;
    readonly number: string;
    readonly day: string;
    readonly taxPointDay: string;
    readonly type: SaftInvoiceType;
    readonly currency: string;
    readonly lines: ReadonlyArray<{ readonly text: string; readonly netMinor: number; readonly vatMinor: number }>;
    readonly expenseAccountCode: string | null;
    readonly corrects: { readonly number: string; readonly text: string } | null;
}

type StoredLine = { label?: string; netMinor: number; vatRateBp: number };

async function salesOf(db: PrismaTx, c: SaftCompany, stood: readonly Stood[]): Promise<Doc[]> {
    const rows = await db.erpSalesDocument.findMany({
        where: { tenantId: c.tenantId, id: { in: stood.map((s) => s.id) } }, take: stood.length,
        select: { id: true, kind: true, customerId: true, documentNumber: true, issueDay: true, taxPointDay: true, currency: true, linesJson: true, noteReason: true, relatesToDocumentId: true },
    });
    const related = await db.erpSalesDocument.findMany({
        where: { tenantId: c.tenantId, id: { in: rows.flatMap((r) => r.relatesToDocumentId ?? []) } }, take: rows.length + 1, select: { id: true, documentNumber: true },
    });
    const numberOf = new Map(related.map((r) => [r.id, r.documentNumber]));
    const byId = new Map(rows.map((r) => [r.id, r]));
    return stood.flatMap((s) => {
        const r = byId.get(s.id);
        if (!r) return [];
        const sign = r.kind === 'CREDIT_NOTE' ? -1 : 1;
        const original = r.relatesToDocumentId ? numberOf.get(r.relatesToDocumentId) : null;
        return [{
            id: r.id, journalNumber: s.number, journalId: s.journalId, partyId: r.customerId, number: r.documentNumber ?? '', day: dateAsDay(r.issueDay), taxPointDay: dateAsDay(r.taxPointDay),
            type: TYPES[r.kind], currency: r.currency, expenseAccountCode: null,
            corrects: original ? { number: original, text: r.noteReason?.trim() || 'Корекция на доставка' } : null,
            lines: (r.linesJson as unknown as StoredLine[]).map((l) => ({ text: l.label?.trim() || SUPPLY_TEXT, netMinor: sign * l.netMinor, vatMinor: sign * vatOf(l.netMinor, l.vatRateBp) })),
        }];
    });
}

async function billsOf(db: PrismaTx, c: SaftCompany, stood: readonly Stood[]): Promise<Doc[]> {
    const rows = await db.erpSupplierBill.findMany({
        where: { tenantId: c.tenantId, id: { in: stood.map((s) => s.id) } }, take: stood.length,
        select: { id: true, supplierId: true, billNumber: true, documentDay: true, currency: true, linesJson: true, netMinor: true, expenseAccountCode: true },
    });
    const byId = new Map(rows.map((r) => [r.id, r]));
    return stood.flatMap((s) => {
        const r = byId.get(s.id);
        if (!r || !r.documentDay || !r.billNumber || !r.currency) return [];
        const day = dateAsDay(r.documentDay);
        return [{
            id: r.id, journalNumber: s.number, journalId: s.journalId, partyId: r.supplierId, number: r.billNumber, day, taxPointDay: day,
            type: (r.netMinor ?? 0) < 0 ? '03' as const : '01' as const, currency: r.currency, expenseAccountCode: r.expenseAccountCode, corrects: null,
            lines: (r.linesJson as unknown as StoredLine[]).map((l) => ({ text: SUPPLY_TEXT, netMinor: l.netMinor, vatMinor: vatOf(l.netMinor, l.vatRateBp) })),
        }];
    });
}

interface Decision {
    readonly periodCode: string;
    readonly excluded: boolean;
    readonly lines: readonly TaxLine[];
    /** A protocol for self-charged tax is a document of its own: its number and days are here and not the supplier's. */
    readonly number: string;
    readonly day: string;
    readonly taxPointDay: string;
}

async function decisionsOf(db: PrismaTx, c: SaftCompany, sourceKind: 'SALES_DOCUMENT' | 'SUPPLIER_BILL', ids: readonly string[]): Promise<Map<string, Decision>> {
    const rows = await db.erpTaxEntry.findMany({
        where: { tenantId: c.tenantId, bookId: c.book.id, sourceKind, sourceId: { in: [...ids] }, entryStatus: { in: ['INCLUDED', 'EXCLUDED'] } }, take: ids.length * 2 + 1,
        select: { sourceId: true, periodCode: true, entryStatus: true, linesJson: true, documentNumber: true, documentDay: true, taxPointDay: true },
    });
    return new Map(rows.map((r) => [r.sourceId, {
        periodCode: r.periodCode, excluded: r.entryStatus === 'EXCLUDED', lines: r.linesJson as unknown as TaxLine[],
        number: r.documentNumber, day: dateAsDay(r.documentDay), taxPointDay: dateAsDay(r.taxPointDay),
    }]));
}

/** НАП's tax code for a line, or null when the treatment has none yet. */
function taxCodeFor(c: SaftCompany, key: string): string {
    const target = c.vat.get(key)?.targetCode;
    if (target) return target;
    c.findings.block('VAT_TREATMENT_UNMAPPED', key);
    return NO_TAX_CODE.code;
}

interface TaxedLine {
    readonly netMinor: number;
    readonly vatMinor: number;
    readonly taxCode: string;
    /** The tax is the return's figure and not the document's. */
    readonly decided: boolean;
    readonly selfCharged: boolean;
    readonly netStated?: SaftStated;
    readonly vatStated?: SaftStated | null;
}
type Taxed = readonly TaxedLine[];

function taxedLines(c: SaftCompany, run: DocumentRun, doc: Doc, decision: Decision | undefined): Taxed | null {
    const plain = () => doc.lines.map((l) => ({ netMinor: l.netMinor, vatMinor: l.vatMinor, taxCode: NO_TAX_CODE.code, decided: false, selfCharged: false }));
    if (!decision) {
        // Before a registration there is no VAT to decide about, so a line carries no treatment.
        if (!c.vatRegistered) return run === 'PROTOCOLS' ? null : plain();
        if (run !== 'PROTOCOLS') c.findings.block('VAT_DECISION_MISSING', doc.id, { register: run });
        return null;
    }
    if (decision.excluded) {
        if (run === 'PROTOCOLS') return null;
        c.findings.warn('DOCUMENT_NOT_IN_VAT_RETURN', doc.id, { register: run });
        return plain();
    }
    const lines = run === 'PROTOCOLS' ? decision.lines.filter((l) => SELF_ASSESSED.has(l.taxCode)) : decision.lines;
    if (lines.length === 0) return null;
    return lines.map((l) => ({
        netMinor: l.baseMinor, vatMinor: l.vatMinor, taxCode: taxCodeFor(c, run === 'PROTOCOLS' ? `${l.taxCode}:SALE` : saftVatKey(l.taxCode, l.deduction)),
        decided: true, selfCharged: SELF_ASSESSED.has(l.taxCode),
    }));
}

/**
 * The lines of a document in another currency at the ledger's amounts. НАП's
 * format holds both, so only a document whose entry says something else, or a
 * currency НАП's list does not have, stops the file.
 */
function inBookCurrency(c: SaftCompany, run: DocumentRun, doc: Doc, lines: Taxed, entry: DocumentEntry | undefined): Taxed {
    if (doc.currency === c.currency || run === 'PROTOCOLS') return lines;
    const parts = lines.map((l, i) => ({ netMinor: doc.lines[i]?.netMinor ?? 0, vatMinor: doc.lines[i]?.vatMinor ?? 0, decidedVatMinor: l.decided ? l.vatMinor : null, selfCharged: l.selfCharged }));
    const converted = entry && isSaftCurrency(doc.currency) ? convertDocument(doc.currency, parts, entry.booked) : null;
    if (converted) return lines.map((l, i) => ({ ...l, ...converted[i] }));
    c.findings.block('DOCUMENT_CURRENCY', doc.id, { currency: doc.currency });
    return lines;
}

interface DocumentEntry { readonly party: string | null; readonly other: string | null; readonly booked: BookedDocument }

/** The balance account and the income account of each document's entry, and what it holds. */
async function accountsOf(db: PrismaTx, c: SaftCompany, side: PartySide, docs: readonly Doc[]): Promise<Map<string, DocumentEntry>> {
    const rows = await db.erpJournalLine.findMany({
        where: { tenantId: c.tenantId, journalId: { in: docs.map((d) => d.journalId) } }, orderBy: [{ journalId: 'asc' }, { lineNo: 'asc' }], take: docs.length * 20,
        select: { journalId: true, accountId: true, debitMinor: true, creditMinor: true, amountMinor: true, lineCurrency: true, rate: true },
    });
    const found = new Map<string, DocumentEntry>();
    for (const row of rows) {
        const at = found.get(row.journalId) ?? { party: null, other: null, booked: { party: null, vatMinor: null } };
        const kind = c.accounts.get(row.accountId)?.controlKind;
        const isParty = kind === 'RECEIVABLE' || kind === 'PAYABLE';
        const debit = row.debitMinor - row.creditMinor;
        // A sale is owed to us on the debit side with its tax on the credit side; a bill is the other way round.
        const minor = (side === 'CUSTOMER') === isParty ? debit : -debit;
        found.set(row.journalId, {
            party: at.party ?? (isParty ? row.accountId : null), other: at.other ?? (!isParty && kind !== 'VAT' ? row.accountId : null),
            booked: {
                // A second line on the party's account leaves no one amount and rate to state.
                party: !isParty ? at.booked.party : at.party !== null ? null : { minor, statedMinor: Math.sign(minor) * row.amountMinor, currency: row.lineCurrency, rate: row.rate },
                vatMinor: kind === 'VAT' ? (at.booked.vatMinor ?? 0) + minor : at.booked.vatMinor,
            },
        });
    }
    return found;
}

/** The items a page's lines name: one item only when exactly one has the line's name. */
async function itemsOf(db: PrismaTx, c: SaftCompany, docs: readonly Doc[]) {
    const keys = [...new Set(docs.flatMap((d) => d.lines.map((l) => erpNameKey(l.text))))];
    const rows = keys.length === 0 ? [] : await db.erpItem.findMany({
        where: { tenantId: c.tenantId, itemLabelKey: { in: keys } }, orderBy: { id: 'asc' }, take: keys.length * 2 + 100, select: { id: true, sku: true, itemLabelKey: true, itemKind: true },
    });
    const byKey = new Map<string, (typeof rows)[number] | null>();
    for (const row of rows) byKey.set(row.itemLabelKey, byKey.has(row.itemLabelKey) ? null : row);
    return byKey;
}

export async function loadDocuments(db: PrismaTx, c: SaftCompany, run: DocumentRun, after: number): Promise<{ documents: SaftDocument[]; next: number | null }> {
    const page = await postedPage(db, c, run, after);
    const stood = page.slice(0, DOCUMENT_PAGE);
    const next = page.length > DOCUMENT_PAGE ? stood[stood.length - 1].number : null;
    if (stood.length === 0) return { documents: [], next: null };
    const sales = run === 'SALES';
    const docs = sales ? await salesOf(db, c, stood) : await billsOf(db, c, stood);
    const decisions = await decisionsOf(db, c, sales ? 'SALES_DOCUMENT' : 'SUPPLIER_BILL', docs.map((d) => d.id));
    const side: PartySide = sales ? 'CUSTOMER' : 'SUPPLIER';
    const taxed = new Map(docs.flatMap((d) => {
        const lines = taxedLines(c, run, d, decisions.get(d.id));
        return lines === null ? [] : [[d.id, lines] as const];
    }));
    const used = docs.filter((d) => taxed.has(d.id));
    const parties = await loadSaftParties(db, c, side, used.map((d) => d.partyId));
    const accounts = await accountsOf(db, c, side, used);
    const items = sales ? await itemsOf(db, c, used) : new Map<string, null>();
    const documents = used.flatMap((d): SaftDocument[] => {
        const party = parties.get(d.partyId);
        if (!party) return [];
        const entry = accounts.get(d.journalId);
        const amounts = inBookCurrency(c, run, d, taxed.get(d.id) as Taxed, entry);
        const income = sales || !d.expenseAccountCode ? (entry?.other ? c.accounts.get(entry.other) : undefined) : c.byCode.get(d.expenseAccountCode);
        const itemIds: string[] = [];
        let unnamedLines = 0;
        const lines = amounts.map((t, i): SaftInvoiceLine => {
            const text = run === 'PROTOCOLS' ? PROTOCOL_TEXT : d.lines[i]?.text ?? SUPPLY_TEXT;
            const item = items.get(erpNameKey(text)) ?? null;
            if (item) itemIds.push(item.id);
            else if (sales) unnamedLines += 1;
            return {
                accountId: nraAccountOf(c, income), productCode: item?.sku ?? '0', service: item ? item.itemKind === 'SERVICE' : null, text, unit: SAFT_PIECE,
                netMinor: t.netMinor, taxCode: t.taxCode, vatMinor: t.vatMinor, netStated: t.netStated, vatStated: t.vatStated,
            };
        });
        const decision = decisions.get(d.id);
        const own = run === 'PROTOCOLS' && decision ? decision : d;
        const ownCurrency = d.currency === c.currency;
        // Tax the document itself charges: the return's figure for a line may be the buyer's own.
        const charged = ownCurrency ? d.lines.reduce((s, l) => s + l.vatMinor, 0) : amounts.reduce((s, l) => s + (l.selfCharged ? 0 : l.vatMinor), 0);
        return [{
            sourceId: d.id, vatPeriod: decision && !decision.excluded ? decision.periodCode : null, itemIds, unnamedLines,
            ownCurrency, dueMinor: amounts.reduce((s, l) => s + l.netMinor, 0) + charged,
            invoice: {
                register: run === 'PURCHASES' ? 'PURCHASES' : 'SALES', number: own.number, partySide: side, partyId: party.id, partyName: party.structure.name, address: party.structure.address,
                accountId: nraAccountOf(c, entry?.party ? c.accounts.get(entry.party) : undefined), day: own.day, type: run === 'PROTOCOLS' ? '09' : d.type,
                transactionId: String(d.journalNumber), taxPointDay: own.taxPointDay, corrects: d.corrects, lines,
            },
        }];
    });
    return { documents, next };
}

/** Documents of the month that have no entry in the ledger: the file would leave them out in silence. */
export async function reportUnpostedDocuments(db: PrismaTx, c: SaftCompany): Promise<void> {
    const days = { gte: new Date(`${c.startsOn}T00:00:00Z`), lte: new Date(`${c.endsOn}T00:00:00Z`) };
    const page = { orderBy: { id: 'asc' as const }, take: 100, select: { id: true } };
    const sales = await db.erpSalesDocument.findMany({ where: { tenantId: c.tenantId, bookId: c.book.id, status: 'ISSUED', journalId: null, issueDay: days }, ...page });
    const bills = await db.erpSupplierBill.findMany({ where: { tenantId: c.tenantId, bookId: c.book.id, status: 'APPROVED', journalId: null, documentDay: days }, ...page });
    for (const d of sales) c.findings.block('DOCUMENT_NOT_POSTED', d.id, { register: 'SALES' });
    for (const d of bills) c.findings.block('DOCUMENT_NOT_POSTED', d.id, { register: 'PURCHASES' });
}

/**
 * Documents whose entry a posted reversal took back, where either of the two
 * stands in this month. The document itself was issued and stays in the file,
 * so a person has to know its entry is gone; where nothing was posted in its
 * place the month's totals differ, and that stops the file.
 */
export async function reportReversedDocuments(db: PrismaTx, c: SaftCompany): Promise<void> {
    const found = (table: Prisma.Sql) => db.$queryRaw<Array<{ id: string; day: string }>>`
        SELECT d."id", MIN(r."entryDate")::text AS "day" FROM ${table} d
          JOIN "ErpJournal" j ON j."id" = d."journalId" AND j."tenantId" = ${c.tenantId}
          JOIN "ErpJournal" r ON r."reversesJournalId" = j."id" AND r."tenantId" = ${c.tenantId} AND r."status" = 'POSTED'
         WHERE d."tenantId" = ${c.tenantId} AND d."bookId" = ${c.book.id}
           AND (j."entryDate" BETWEEN ${c.startsOn}::date AND ${c.endsOn}::date OR r."entryDate" BETWEEN ${c.startsOn}::date AND ${c.endsOn}::date)
         GROUP BY d."id" ORDER BY d."id" LIMIT 100`;
    const [sales, bills] = [await found(Prisma.sql`"ErpSalesDocument"`), await found(Prisma.sql`"ErpSupplierBill"`)];
    for (const d of sales) c.findings.warn('DOCUMENT_REVERSED', d.id, { register: 'SALES', reversedOn: d.day });
    for (const d of bills) c.findings.warn('DOCUMENT_REVERSED', d.id, { register: 'PURCHASES', reversedOn: d.day });
}
