/**
 * Every section of a SAF-T file against the books it claims to repeat
 * (Inflect Business P19): the frozen close, the sales documents, the supplier
 * bills, the VAT return and the asset register. Each comparison reads its
 * other side by a question of its own. A difference stops the file and names
 * both figures; nothing here ever changes a figure so that it ties.
 */
import type { PrismaTx } from '@/lib/db-context';
import { Prisma } from '@prisma/client';
import { SELF_ASSESSED } from '@/lib/erp/saft/mappings';
import { frozenPackagesInTx } from '../tax-support';
import { bankAccountIds } from './sections/journals';
import { accountSumsInTx, closingOf, type LedgerSum } from './sections/ledger-sums';
import type { SaftCompany } from './company';
import type { SaftClose, SaftMonth } from './period';
import type { Tally } from './tally';

const ZERO = BigInt(0);

/** One comparison that was made. Amounts are decimal text of minor units. */
export interface SaftTie { readonly code: string; readonly file: string; readonly books: string }

/** What the scan of a month added up. */
export interface MonthSums {
    readonly ledger: Tally;
    readonly payments: Tally;
    readonly sales: Tally;
    readonly protocols: Tally;
    readonly purchases: Tally;
    /** Net of the documents in the book's own currency, by register: those the books can be asked about. */
    readonly nets: Record<string, string>;
    /** VAT of the documents the return of this month reports, by register. */
    readonly vat: Record<string, string>;
    /** Balances of the parties, by the kind of control account. */
    readonly parties: Record<string, { opening: string; closing: string }>;
    readonly ties: SaftTie[];
}

/** Record one comparison, and stop the file when the two sides differ. */
export function tie(c: SaftCompany, ties: SaftTie[], code: string, file: bigint | number, books: bigint | number, subject: string | null = null): void {
    const [a, b] = [String(file), String(books)];
    if (subject === null) ties.push({ code, file: a, books: b });
    if (a !== b) c.findings.block(`${code}_DIFFERS`, subject, { file: a, books: b });
}

function frozenBalances(c: SaftCompany, frozen: SaftClose['frozen']): Map<string, bigint> {
    const byCode = new Map<string, bigint>();
    for (const row of frozen.trialBalance) {
        if (row.currency !== c.currency) c.findings.block('BALANCE_CURRENCY', row.accountCode, { currency: row.currency });
        byCode.set(row.accountCode, (byCode.get(row.accountCode) ?? ZERO) + BigInt(row.debitMinor) - BigInt(row.creditMinor));
    }
    return byCode;
}

function tieBalances(c: SaftCompany, ties: SaftTie[], code: string, sums: ReadonlyMap<string, LedgerSum>, of: (s: LedgerSum) => bigint, frozen: SaftClose['frozen']): void {
    const books = frozenBalances(c, frozen);
    const file = new Map([...sums].map(([id, s]) => [c.accounts.get(id)?.code ?? id, of(s)]));
    let [fileDebit, booksDebit] = [ZERO, ZERO];
    for (const account of [...new Set([...file.keys(), ...books.keys()])].sort()) {
        const [a, b] = [file.get(account) ?? ZERO, books.get(account) ?? ZERO];
        if (a > ZERO) fileDebit += a;
        if (b > ZERO) booksDebit += b;
        tie(c, ties, code, a, b, account);
    }
    ties.push({ code, file: String(fileDebit), books: String(booksDebit) });
}

interface Count { n: string; a: string; b: string }
const numbers = (rows: Count[]) => ({ n: Number(rows[0]?.n ?? 0), a: BigInt(rows[0]?.a ?? '0'), b: BigInt(rows[0]?.b ?? '0') });

async function tieLedger(db: PrismaTx, c: SaftCompany, month: SaftMonth, sums: ReadonlyMap<string, LedgerSum>, t: MonthSums): Promise<void> {
    tieBalances(c, t.ties, 'CLOSING_BALANCE', sums, closingOf, month.close.frozen);
    // The first month a company closes here has nothing before it to open with but the ledger itself.
    if (month.before) tieBalances(c, t.ties, 'OPENING_BALANCE', sums, (s) => s.openingMinor, month.before.frozen);
    const posted = await db.erpJournal.count({ where: { tenantId: c.tenantId, bookId: c.book.id, status: 'POSTED', entryDate: { gte: new Date(`${c.startsOn}T00:00:00Z`), lte: new Date(`${c.endsOn}T00:00:00Z`) } } });
    tie(c, t.ties, 'LEDGER_COUNT', t.ledger.entries, posted);
    const all = [...sums.values()];
    tie(c, t.ties, 'LEDGER_DEBIT', BigInt(t.ledger.debit), all.reduce((x, s) => x + s.debitMinor, ZERO));
    tie(c, t.ties, 'LEDGER_CREDIT', BigInt(t.ledger.credit), all.reduce((x, s) => x + s.creditMinor, ZERO));
}

/** The customers and suppliers together must hold what their control accounts hold. A line on one that names nobody breaks it. */
function tieParties(c: SaftCompany, sums: ReadonlyMap<string, LedgerSum>, t: MonthSums): void {
    for (const kind of ['RECEIVABLE', 'PAYABLE'] as const) {
        const own = [...sums].filter(([id]) => c.accounts.get(id)?.controlKind === kind).map(([, s]) => s);
        const party = t.parties[kind] ?? { opening: '0', closing: '0' };
        tie(c, t.ties, `${kind}_OPENING`, BigInt(party.opening), own.reduce((x, s) => x + s.openingMinor, ZERO));
        tie(c, t.ties, `${kind}_CLOSING`, BigInt(party.closing), own.reduce((x, s) => x + closingOf(s), ZERO));
    }
}

const inMonth = (c: SaftCompany) => Prisma.sql`j."tenantId" = ${c.tenantId} AND j."bookId" = ${c.book.id} AND j."status" = 'POSTED' AND j."entryDate" BETWEEN ${c.startsOn}::date AND ${c.endsOn}::date`;

async function tieDocuments(db: PrismaTx, c: SaftCompany, t: MonthSums): Promise<void> {
    const sales = numbers(await db.$queryRaw<Count[]>`
        SELECT COUNT(*)::text AS "n", '0' AS "b",
               COALESCE(SUM(CASE WHEN d."kind" = 'CREDIT_NOTE' THEN -d."netMinor"::bigint ELSE d."netMinor" END) FILTER (WHERE d."currency" = ${c.currency}), 0)::text AS "a"
          FROM "ErpSalesDocument" d JOIN "ErpJournal" j ON j."id" = d."journalId" WHERE d."tenantId" = ${c.tenantId} AND ${inMonth(c)}`);
    const bills = numbers(await db.$queryRaw<Count[]>`
        SELECT COUNT(*)::text AS "n", '0' AS "b", COALESCE(SUM(d."netMinor"::bigint) FILTER (WHERE d."currency" = ${c.currency}), 0)::text AS "a"
          FROM "ErpSupplierBill" d JOIN "ErpJournal" j ON j."id" = d."journalId" WHERE d."tenantId" = ${c.tenantId} AND ${inMonth(c)}`);
    tie(c, t.ties, 'SALES_COUNT', t.sales.entries, sales.n);
    tie(c, t.ties, 'SALES_NET', BigInt(t.nets.SALES ?? '0'), sales.a);
    tie(c, t.ties, 'PURCHASES_COUNT', t.purchases.entries, bills.n);
    tie(c, t.ties, 'PURCHASES_NET', BigInt(t.nets.PURCHASES ?? '0'), bills.a);
}

/** Money that settled a party's or the tax office's account, asked of the ledger directly. */
async function tiePayments(db: PrismaTx, c: SaftCompany, t: MonthSums): Promise<void> {
    const banks = bankAccountIds(c);
    const accounts = [...c.accounts.values()].filter((a) => !banks.includes(a.id));
    const party = accounts.filter((a) => a.controlKind === 'RECEIVABLE' || a.controlKind === 'PAYABLE').map((a) => a.id);
    const tax = accounts.filter((a) => /^45/.test(a.nra ?? '') && !party.includes(a.id)).map((a) => a.id);
    const NONE = [''];
    const found = banks.length === 0 ? { n: 0, a: ZERO, b: ZERO } : numbers(await db.$queryRaw<Count[]>`
        SELECT COUNT(*)::text AS "n", COALESCE(SUM(l."creditMinor"::bigint), 0)::text AS "a", COALESCE(SUM(l."debitMinor"::bigint), 0)::text AS "b"
          FROM "ErpJournalLine" l JOIN "ErpJournal" j ON j."id" = l."journalId"
         WHERE l."tenantId" = ${c.tenantId} AND ${inMonth(c)}
           AND ((l."accountId" IN (${Prisma.join(party.length > 0 ? party : NONE)}) AND (l."customerId" IS NOT NULL OR l."supplierId" IS NOT NULL)) OR l."accountId" IN (${Prisma.join(tax.length > 0 ? tax : NONE)}))
           AND EXISTS (SELECT 1 FROM "ErpJournalLine" m WHERE m."journalId" = j."id" AND m."tenantId" = ${c.tenantId} AND m."accountId" IN (${Prisma.join(banks)}))`);
    tie(c, t.ties, 'PAYMENT_LINES', t.payments.entries, found.n);
    tie(c, t.ties, 'PAYMENTS_IN', BigInt(t.payments.debit), found.a);
    tie(c, t.ties, 'PAYMENTS_OUT', BigInt(t.payments.credit), found.b);
}

interface Decided { inFile: boolean; taxCode: string; deduction: string | null; entries: string; base: string; vat: string }

/**
 * The documents of the file, plus what the return reports and the file cannot
 * hold, must be the return itself. A document stands in the month of its
 * ledger entry and may be reported in another, so what lies outside is named
 * with its figures and is not an error.
 */
async function tieVat(db: PrismaTx, c: SaftCompany, month: SaftMonth, t: MonthSums): Promise<void> {
    if (!c.vatRegistered) return;
    const decided = await db.$queryRaw<Decided[]>`
        SELECT f."inFile", x->>'taxCode' AS "taxCode", x->>'deduction' AS "deduction", COUNT(DISTINCT f."id")::text AS "entries",
               SUM((x->>'baseMinor')::bigint)::text AS "base", SUM((x->>'vatMinor')::bigint)::text AS "vat"
          FROM (SELECT e."id", e."linesJson", (
                    EXISTS (SELECT 1 FROM "ErpSalesDocument" d JOIN "ErpJournal" j ON j."id" = d."journalId" WHERE e."sourceKind" = 'SALES_DOCUMENT' AND d."id" = e."sourceId" AND d."tenantId" = ${c.tenantId} AND ${inMonth(c)})
                 OR EXISTS (SELECT 1 FROM "ErpSupplierBill" d JOIN "ErpJournal" j ON j."id" = d."journalId" WHERE e."sourceKind" = 'SUPPLIER_BILL' AND d."id" = e."sourceId" AND d."tenantId" = ${c.tenantId} AND ${inMonth(c)})) AS "inFile"
                  FROM "ErpTaxEntry" e WHERE e."tenantId" = ${c.tenantId} AND e."bookId" = ${c.book.id} AND e."periodCode" = ${month.label} AND e."entryStatus" = 'INCLUDED') f
         CROSS JOIN LATERAL jsonb_array_elements(f."linesJson") x GROUP BY 1, 2, 3 ORDER BY 1, 2, 3`;
    const isSale = (d: Decided) => d.taxCode.startsWith('OUT_') || SELF_ASSESSED.has(d.taxCode);
    const isPurchase = (d: Decided) => !d.taxCode.startsWith('OUT_');
    const vatOf = (rows: readonly Decided[]) => rows.reduce((x, d) => x + BigInt(d.vat), ZERO);
    const inside = decided.filter((d) => d.inFile);
    tie(c, t.ties, 'SALES_VAT', BigInt(t.vat.SALES ?? '0') + BigInt(t.vat.PROTOCOLS ?? '0'), vatOf(inside.filter(isSale)));
    tie(c, t.ties, 'PURCHASES_VAT', BigInt(t.vat.PURCHASES ?? '0'), vatOf(inside.filter(isPurchase)));
    for (const d of decided.filter((one) => !one.inFile)) {
        c.findings.warn('VAT_ENTRY_NOT_IN_FILE', d.deduction ? `${d.taxCode}:${d.deduction}` : d.taxCode, { entries: d.entries, baseMinor: d.base, vatMinor: d.vat });
    }
    const latest = (await frozenPackagesInTx(db, c.tenantId, c.book.id, month.label)).filter((p) => p.taxService === 'VAT_RETURN').at(-1);
    if (!latest) {
        c.findings.warn('VAT_RETURN_NOT_APPROVED', month.label);
        return;
    }
    const pack = await db.erpTaxPackage.findFirst({ where: { id: latest.id, tenantId: c.tenantId }, select: { boxesJson: true } });
    const box = (name: string) => BigInt(String((pack?.boxesJson as Record<string, number | string> | null)?.[name] ?? 0));
    tie(c, t.ties, 'VAT_RETURN_SALES', vatOf(decided.filter(isSale)), box('20'));
    tie(c, t.ties, 'VAT_RETURN_FULL_CREDIT', vatOf(decided.filter((d) => isPurchase(d) && d.deduction === 'FULL')), box('41'));
    tie(c, t.ties, 'VAT_RETURN_PARTIAL_CREDIT', vatOf(decided.filter((d) => isPurchase(d) && d.deduction === 'PARTIAL')), box('42'));
}

/** Everything a month's file is held against, before a line of it is written. */
export async function tieMonthInTx(db: PrismaTx, c: SaftCompany, month: SaftMonth, t: MonthSums): Promise<void> {
    const sums = await accountSumsInTx(db, c);
    await tieLedger(db, c, month, sums, t);
    tieParties(c, sums, t);
    await tieDocuments(db, c, t);
    await tiePayments(db, c, t);
    await tieVat(db, c, month, t);
}

/** The register's cost and depreciation against what the ledger holds on the same accounts at the year's end. */
export async function tieYearInTx(db: PrismaTx, c: SaftCompany, frozen: SaftClose['frozen'], balances: Readonly<Record<string, string>>, ties: SaftTie[]): Promise<void> {
    const sums = await accountSumsInTx(db, c);
    tieBalances(c, ties, 'CLOSING_BALANCE', sums, closingOf, frozen);
    for (const code of Object.keys(balances).sort()) {
        const account = c.byCode.get(code);
        const sum = account && sums.get(account.id);
        tie(c, ties, 'ASSET_BALANCE', BigInt(balances[code]), sum ? closingOf(sum) : ZERO, code);
    }
    const side = (of: (code: string) => bigint) => Object.keys(balances).reduce((x, code) => x + of(code), ZERO);
    ties.push({
        code: 'ASSET_BALANCE', file: String(side((code) => BigInt(balances[code]))),
        books: String(side((code) => { const a = c.byCode.get(code); const s = a && sums.get(a.id); return s ? closingOf(s) : ZERO; })),
    });
}
