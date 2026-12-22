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
import type { SaftInvoice, SaftInvoiceLine } from '@/lib/erp/saft/records';
import type { TaxLine } from '@/lib/erp/vat/registers';
import { vatOf } from '@/lib/erp/routing';
import { nraAccountOf, type SaftCompany } from '../company';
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
    /** Its own currency when that is not the book's: its amounts here are then the VAT decision's. */
    readonly foreignCurrency: string | null;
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

interface Decision { readonly periodCode: string; readonly excluded: boolean; readonly lines: readonly TaxLine[] }

async function decisionsOf(db: PrismaTx, c: SaftCompany, sourceKind: 'SALES_DOCUMENT' | 'SUPPLIER_BILL', ids: readonly string[]): Promise<Map<string, Decision>> {
    const rows = await db.erpTaxEntry.findMany({
        where: { tenantId: c.tenantId, bookId: c.book.id, sourceKind, sourceId: { in: [...ids] }, entryStatus: { in: ['INCLUDED', 'EXCLUDED'] } }, take: ids.length * 2 + 1,
        select: { sourceId: true, periodCode: true, entryStatus: true, linesJson: true },
    });
    return new Map(rows.map((r) => [r.sourceId, { periodCode: r.periodCode, excluded: r.entryStatus === 'EXCLUDED', lines: r.linesJson as unknown as TaxLine[] }]));
}

/** НАП's tax code for a line, or null when the treatment has none yet. */
function taxCodeFor(c: SaftCompany, key: string): string {
    const target = c.vat.get(key)?.targetCode;
    if (target) return target;
    c.findings.block('VAT_TREATMENT_UNMAPPED', key);
    return NO_TAX_CODE.code;
}

type Taxed = ReadonlyArray<{ readonly netMinor: number; readonly vatMinor: number; readonly taxCode: string }>;

function taxedLines(c: SaftCompany, run: DocumentRun, doc: Doc, decision: Decision | undefined): Taxed | null {
    const plain = () => doc.lines.map((l) => ({ netMinor: l.netMinor, vatMinor: l.vatMinor, taxCode: NO_TAX_CODE.code }));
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
    return lines.map((l) => ({ netMinor: l.baseMinor, vatMinor: l.vatMinor, taxCode: taxCodeFor(c, run === 'PROTOCOLS' ? `${l.taxCode}:SALE` : saftVatKey(l.taxCode, l.deduction)) }));
}

interface JournalSide { readonly party: string | null; readonly other: string | null }

/** The balance account and the income account of each document's entry. */
async function accountsOf(db: PrismaTx, c: SaftCompany, docs: readonly Doc[]): Promise<Map<string, JournalSide>> {
    const rows = await db.erpJournalLine.findMany({
        where: { tenantId: c.tenantId, journalId: { in: docs.map((d) => d.journalId) } }, orderBy: [{ journalId: 'asc' }, { lineNo: 'asc' }], take: docs.length * 20,
        select: { journalId: true, accountId: true },
    });
    const found = new Map<string, JournalSide>();
    for (const row of rows) {
        const at = found.get(row.journalId) ?? { party: null, other: null };
        const kind = c.accounts.get(row.accountId)?.controlKind;
        const isParty = kind === 'RECEIVABLE' || kind === 'PAYABLE';
        found.set(row.journalId, { party: at.party ?? (isParty ? row.accountId : null), other: at.other ?? (!isParty && kind !== 'VAT' ? row.accountId : null) });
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
    const accounts = await accountsOf(db, c, used);
    const items = sales ? await itemsOf(db, c, used) : new Map<string, null>();
    const documents = used.flatMap((d): SaftDocument[] => {
        const party = parties.get(d.partyId);
        if (!party) return [];
        if (d.currency !== c.currency && !decisions.has(d.id)) c.findings.block('DOCUMENT_CURRENCY', d.id, { currency: d.currency });
        const entry = accounts.get(d.journalId);
        const income = sales || !d.expenseAccountCode ? (entry?.other ? c.accounts.get(entry.other) : undefined) : c.byCode.get(d.expenseAccountCode);
        const itemIds: string[] = [];
        let unnamedLines = 0;
        const lines = (taxed.get(d.id) as Taxed).map((t, i): SaftInvoiceLine => {
            const text = run === 'PROTOCOLS' ? PROTOCOL_TEXT : d.lines[i]?.text ?? SUPPLY_TEXT;
            const item = items.get(erpNameKey(text)) ?? null;
            if (item) itemIds.push(item.id);
            else if (sales) unnamedLines += 1;
            return {
                accountId: nraAccountOf(c, income), productCode: item?.sku ?? '0', service: item ? item.itemKind === 'SERVICE' : null, text, unit: SAFT_PIECE,
                netMinor: t.netMinor, taxCode: t.taxCode, vatMinor: t.vatMinor,
            };
        });
        const decision = decisions.get(d.id);
        return [{
            sourceId: d.id, vatPeriod: decision && !decision.excluded ? decision.periodCode : null, itemIds, unnamedLines,
            foreignCurrency: d.currency === c.currency ? null : d.currency,
            invoice: {
                register: run === 'PURCHASES' ? 'PURCHASES' : 'SALES', number: d.number, partySide: side, partyId: party.id, partyName: party.structure.name, address: party.structure.address,
                accountId: nraAccountOf(c, entry?.party ? c.accounts.get(entry.party) : undefined), day: d.day, type: run === 'PROTOCOLS' ? '09' : d.type,
                transactionId: String(d.journalNumber), taxPointDay: d.taxPointDay, corrects: d.corrects, lines,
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
