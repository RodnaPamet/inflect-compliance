/**
 * The month's file, stage by stage (Inflect Business P19). The scan reads
 * every section once, adds it up and holds it against the books; the writing
 * reads the same pages again. See `build.ts` for why there are two readings.
 */
import { SAFT_PIECE } from '@/lib/erp/saft/codes';
import { invoiceSides, openInvoices, openLedger, closeLedger, openPayments, partyList, writeAccount, writeInvoice, writeNoInvoices, writeNoParty, writeNoPayments, writeNoTransactions, writeParty, writePayment, writeTransaction, type SaftInvoiceSection } from '@/lib/erp/saft/write-monthly';
import { writeNoProduct, writeProduct, writeTaxTable, writeUnits } from '@/lib/erp/saft/write-shared';
import { TOO_LARGE, type SaftFlow, type SaftStage, type StageRun } from './build';
import { nraAccountOf, watched, type SaftAccountFacts, type SaftCompany } from './company';
import type { SaftMonth } from './period';
import { loadDocuments, reportUnpostedDocuments, type DocumentRun } from './sections/documents';
import { companyFacts, startFile } from './sections/header';
import { bankAccountIds, loadJournals, partiesOfJournals, toPayment, toTransaction } from './sections/journals';
import { accountSumsInTx, closingOf, type LedgerSum, type PartySide } from './sections/ledger-sums';
import { loadPartyRecords, type PartyTotals } from './sections/parties';
import { loadProducts, PRODUCTS_MAX, unitsOf } from './sections/products';
import { addKey, addTo, bothOf, tally, totalsOf, type Tally } from './tally';
import { tieMonthInTx, type MonthSums } from './tie-outs';

export interface MonthTally extends MonthSums {
    /** Tax codes the documents use, for the table of taxes. */
    codes: string[];
    /** The items the documents name. */
    items: string[];
    /** Whether a line names no item, so the list of products needs the one that stands for none. */
    unnamed: number;
    paymentCount: number;
    /** The records written, to be the ones scanned. */
    partyRecords: Record<PartySide, number>;
}

const emptyMonth = (): MonthTally => ({
    ledger: tally(), payments: tally(), sales: tally(), protocols: tally(), purchases: tally(), nets: {}, vat: {}, parties: {}, ties: [], codes: [], items: [], unnamed: 0, paymentCount: 0, partyRecords: { CUSTOMER: 0, SUPPLIER: 0 },
});

type Run = StageRun<MonthTally>;
const RUNS: ReadonlyArray<{ readonly run: DocumentRun; readonly tally: 'sales' | 'protocols' | 'purchases' }> = [
    { run: 'SALES', tally: 'sales' }, { run: 'PROTOCOLS', tally: 'protocols' }, { run: 'PURCHASES', tally: 'purchases' },
];
const union = (a: readonly string[], b: readonly string[]) => [...new Set([...a, ...b])].sort();
const after = (cursor: Run['cursor']) => (typeof cursor === 'number' ? cursor : 0);

// ─── The scan ──────────────────────────────────────────────────────────

const scanLedger = async ({ db, c, cursor, tally: t }: Run) => {
    const { journals, next } = await loadJournals(db, c, after(cursor));
    for (const j of journals) addTo(t.ledger, 1, j.lines.reduce((s, l) => s + l.debitMinor, 0), j.lines.reduce((s, l) => s + l.creditMinor, 0));
    return { next, work: journals.length };
};

const scanPayments = async ({ db, c, cursor, tally: t }: Run) => {
    const banks = bankAccountIds(c);
    if (banks.length === 0) return { next: null, work: 0 };
    const { journals, next } = await loadJournals(db, c, after(cursor), banks);
    const parties = await partiesOfJournals(db, c, journals);
    for (const j of journals) {
        const p = toPayment(c, j, parties);
        if (!p) continue;
        t.paymentCount += 1;
        const side = (incoming: boolean) => p.lines.reduce((s, l) => s + (l.incoming === incoming ? l.amountMinor : 0), 0);
        addTo(t.payments, p.lines.length, side(true), side(false));
    }
    return { next, work: journals.length };
};

const scanDocuments = ({ run, tally: name }: (typeof RUNS)[number]): SaftStage<MonthTally> => ({
    name: `SCAN_${run}`,
    async run({ db, c, cursor, tally: t }) {
        const { documents, next } = await loadDocuments(db, c, run, after(cursor));
        for (const d of documents) {
            const { debitMinor, creditMinor } = invoiceSides(d.invoice);
            addTo(t[name], 1, debitMinor, creditMinor);
            const net = d.invoice.lines.reduce((s, l) => s + l.netMinor, 0);
            const vat = d.invoice.lines.reduce((s, l) => s + l.vatMinor, 0);
            if (d.foreignCurrency) c.findings.warn('DOCUMENT_FOREIGN_CURRENCY', d.sourceId, { currency: d.foreignCurrency, netMinor: String(net) });
            else addKey(t.nets, run, net);
            if (d.vatPeriod === c.label) addKey(t.vat, run, vat);
            else if (d.vatPeriod !== null && run !== 'PROTOCOLS') c.findings.warn('DOCUMENT_IN_OTHER_VAT_MONTH', d.sourceId, { vatPeriod: d.vatPeriod, netMinor: String(net), vatMinor: String(vat) });
            t.codes = union(t.codes, d.invoice.lines.map((l) => l.taxCode));
            t.items = union(t.items, d.itemIds);
            t.unnamed += d.unnamedLines;
        }
        if (t.items.length > PRODUCTS_MAX) c.findings.block(TOO_LARGE, null, { items: String(t.items.length) });
        // A document brings its party, its lines, its entry and its decision with it.
        return { next, work: documents.length * 2 };
    },
});

async function partyPage(x: Run, side: PartySide) {
    const sums: PartyTotals = Object.fromEntries(Object.entries(x.tally.parties).map(([kind, s]) => [kind, { opening: BigInt(s.opening), closing: BigInt(s.closing) }]));
    const page = await loadPartyRecords(x.db, x.c, side, typeof x.cursor === 'string' ? x.cursor : '', sums);
    return { ...page, sums };
}

const scanParties = (side: PartySide): SaftStage<MonthTally> => ({
    name: `SCAN_${side}S`,
    async run(x) {
        const { records, next, sums } = await partyPage(x, side);
        for (const [kind, s] of Object.entries(sums)) x.tally.parties[kind] = { opening: s.opening.toString(), closing: s.closing.toString() };
        x.tally.partyRecords[side] += records.length;
        return { next, work: records.length };
    },
});

/**
 * The accounts a file lists: every one with a balance or a turnover. The
 * format has no way to list none, so a company that has posted nothing yet
 * lists the accounts it has set up, all at zero.
 */
function listedAccounts(c: SaftCompany, sums: ReadonlyMap<string, LedgerSum>): SaftAccountFacts[] {
    const all = [...c.accounts.values()];
    if (sums.size > 0) return all.filter((a) => sums.has(a.id));
    const mapped = all.filter((a) => a.nra !== null);
    return mapped.length > 0 ? mapped : all;
}
const NO_SUM = { openingMinor: BigInt(0), debitMinor: BigInt(0), creditMinor: BigInt(0) };

/** What no page of records shows: the company's details, the accounts and the products. */
const scanSettings: SaftStage<MonthTally> = {
    name: 'SCAN_SETTINGS',
    async run({ db, c, tally: t }) {
        await companyFacts(db, c);
        for (const account of listedAccounts(c, await accountSumsInTx(db, c))) nraAccountOf(c, account);
        await loadProducts(db, c, t.items);
        await reportUnpostedDocuments(db, c);
        if (t.unnamed > 0) c.findings.warn('LINES_WITHOUT_ITEM', null, { lines: String(t.unnamed) });
        return { next: null, work: 50 };
    },
};

const settle = (month: SaftMonth): SaftStage<MonthTally> => ({
    name: 'TIE_OUTS',
    async run({ db, c, tally: t }) {
        await tieMonthInTx(db, c, month, t);
        return { next: null, work: 50 };
    },
});

/** The scans that show what a month still wants from the company, which need no locked month. */
export const monthGapScan: { readonly empty: () => MonthTally; readonly stages: readonly SaftStage<MonthTally>[] } = {
    empty: emptyMonth, stages: [...RUNS.map(scanDocuments), scanSettings, scanParties('CUSTOMER'), scanParties('SUPPLIER')],
};

// ─── The file ──────────────────────────────────────────────────────────

const writeStart = async (x: Run) => {
    const { db, c, w } = x;
    await startFile(x, { kind: 'MONTHLY', year: c.year, month: c.month as number });
    w.open('MasterFilesMonthly').open('GeneralLedgerAccounts');
    const sums = await accountSumsInTx(db, c);
    const listed = listedAccounts(c, sums);
    for (const account of listed) {
        const s = sums.get(account.id) ?? NO_SUM;
        watched(c, w, account.code, () => writeAccount(w, {
            accountId: nraAccountOf(c, account), ownCode: account.code, name: account.label, accountType: account.type, openingMinor: s.openingMinor, closingMinor: closingOf(s),
        }));
    }
    w.close('GeneralLedgerAccounts');
    return { next: null, work: listed.length };
};

const writeParties = (side: PartySide): SaftStage<MonthTally> => ({
    name: `${side}S`,
    async run(x) {
        const { c, w, cursor } = x;
        const { records, next } = await partyPage(x, side);
        if (cursor === null) w.open(partyList(side));
        for (const { subject, record } of records) watched(c, w, subject, () => writeParty(w, side, record));
        if (cursor === null && next === null && records.length === 0) writeNoParty(w, side);
        if (next === null) w.close(partyList(side));
        return { next, work: records.length };
    },
});

const writeTables = async ({ db, c, w, tally: t }: Run) => {
    writeTaxTable(w, t.codes);
    const products = await loadProducts(db, c, t.items);
    writeUnits(w, unitsOf(products));
    w.open('Products');
    for (const p of products) watched(c, w, p.code, () => writeProduct(w, p));
    // Lines that name no item point at the product 0, so it stands beside the others whenever there is one.
    if (products.length === 0 || t.unnamed > 0 || t.purchases.entries + t.protocols.entries > 0) writeNoProduct(w, SAFT_PIECE);
    w.close('Products').close('MasterFilesMonthly');
    return { next: null, work: products.length };
};

const writeLedger = async ({ db, c, w, cursor, tally: t }: Run) => {
    const month = c.month as number;
    const { journals, next } = await loadJournals(db, c, after(cursor));
    if (t.ledger.entries === 0) writeNoTransactions(w, c.year, month, c.currency);
    else {
        if (cursor === null) openLedger(w, totalsOf(t.ledger));
        const parties = await partiesOfJournals(db, c, journals);
        for (const j of journals) watched(c, w, `journal ${j.number}`, () => writeTransaction(w, toTransaction(c, j, parties), c.year, month, c.currency));
        if (next === null) closeLedger(w);
    }
    if (next === null) w.open('SourceDocumentsMonthly');
    return { next, work: journals.length * 2 };
};

/** One section of invoices, written from one or more runs of documents. */
const writeInvoices = (section: SaftInvoiceSection, runs: readonly DocumentRun[], of: (t: MonthTally) => Tally): SaftStage<MonthTally>[] =>
    runs.map((run, i) => ({
        name: run,
        async run({ db, c, w, cursor, tally: t }) {
            const all = of(t);
            if (all.entries === 0) {
                if (i === 0) writeNoInvoices(w, section, c.currency);
                return { next: null, work: 0 };
            }
            if (i === 0 && cursor === null) openInvoices(w, section, totalsOf(all));
            const { documents, next } = await loadDocuments(db, c, run, after(cursor));
            for (const d of documents) watched(c, w, d.sourceId, () => writeInvoice(w, d.invoice, c.currency));
            if (i === runs.length - 1 && next === null) w.close(section);
            return { next, work: documents.length * 2 };
        },
    }));

const writePayments = async ({ db, c, w, cursor, tally: t }: Run) => {
    if (t.payments.entries === 0) {
        writeNoPayments(w, c.currency);
        return { next: null, work: 0 };
    }
    if (cursor === null) openPayments(w, totalsOf(t.payments));
    const { journals, next } = await loadJournals(db, c, after(cursor), bankAccountIds(c));
    const parties = await partiesOfJournals(db, c, journals);
    for (const j of journals) {
        const p = toPayment(c, j, parties);
        if (p) watched(c, w, `journal ${j.number}`, () => writePayment(w, p, c.year, c.month as number, c.currency));
    }
    if (next === null) w.close('Payments');
    return { next, work: journals.length };
};

export function monthlyFlow(month: SaftMonth): SaftFlow<MonthTally> {
    return {
        kind: 'MONTHLY', empty: emptyMonth, ties: (t) => t.ties,
        scan: [
            { name: 'SCAN_LEDGER', run: scanLedger }, { name: 'SCAN_PAYMENTS', run: scanPayments }, ...RUNS.map(scanDocuments),
            scanParties('CUSTOMER'), scanParties('SUPPLIER'), scanSettings, settle(month),
        ],
        write: [
            { name: 'START', run: writeStart }, writeParties('CUSTOMER'), writeParties('SUPPLIER'), { name: 'TABLES', run: writeTables }, { name: 'LEDGER', run: writeLedger },
            ...writeInvoices('SalesInvoices', ['SALES', 'PROTOCOLS'], (t) => bothOf(t.sales, t.protocols)),
            { name: 'PAYMENTS', run: writePayments },
            ...writeInvoices('PurchaseInvoices', ['PURCHASES'], (t) => t.purchases),
            { name: 'END', run: async ({ w }) => { w.close('SourceDocumentsMonthly').close('AuditFile'); return { next: null, work: 0 }; } },
        ],
        expected: (t) => ({
            transactions: t.ledger.entries, salesInvoices: t.sales.entries + t.protocols.entries, purchaseInvoices: t.purchases.entries, paymentLines: t.payments.entries, payments: t.paymentCount,
            customers: t.partyRecords.CUSTOMER, suppliers: t.partyRecords.SUPPLIER,
        }),
    };
}
