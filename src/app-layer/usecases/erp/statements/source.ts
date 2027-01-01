/**
 * Everything a year's statements are made from, read in one transaction
 * (Inflect Business P18.3): the ledger's sums per account, the mapping of
 * accounts, the prior year's figures and the year's closes. The hash covers
 * all of it, so a set is approved only while the ledger still says the same.
 */
import type { Prisma } from '@prisma/client';
import type { RequestContext } from '@/app-layer/types';
import type { PrismaTx } from '@/lib/db-context';
import { badRequest, ConflictError } from '@/lib/errors/types';
import { dayAsDate, periodBounds } from '@/lib/erp/books';
import { ERP_CLOSE_SOURCE_SYSTEM, ERP_CLOSING_TRANSFER_DOCUMENT } from '@/lib/erp/close/contract';
import { buildStatements, type StatementAccountInput, type StatementCheck, type StatementOverride } from '@/lib/erp/statements/builder';
import { isCashLine, STATEMENT_CATALOGUE_VERSION } from '@/lib/erp/statements/catalogue';
import type { FiledFigures, PriorFigures, StatementCurrency } from '@/lib/erp/statements/comparatives';
import { statementContent, storedLeaves, type StatementContent, type StoredStatements } from '@/lib/erp/statements/content';
import { contentHashOf } from '@/lib/erp/vat/hash';
import { readYearClosesInTx, type MonthClose } from '../close/year';

export const STATEMENT_BASES = ['PROVISIONAL', 'FINAL'] as const;
export type StatementBasis = (typeof STATEMENT_BASES)[number];

/** A chart is far smaller; reading past this would hide accounts. */
export const STATEMENT_ACCOUNTS_MAX = 2000;
const MAPPING_ROWS_MAX = 10000;

export function cleanFiscalYear(value: unknown): number {
    if (typeof value !== 'number' || !Number.isInteger(value) || value < 2000 || value > 2100) {
        throw badRequest('A fiscal year is a whole number from 2000 to 2100.', { reason: 'ERP_FIELD_INVALID', field: 'fiscalYear' });
    }
    return value;
}

export function currencyOfYear(year: number): StatementCurrency {
    return periodBounds(`${year}-01`).currency as StatementCurrency;
}

interface Sums { readonly debit: bigint; readonly credit: bigint }
const NONE: Sums = { debit: BigInt(0), credit: BigInt(0) };

async function sums(
    db: PrismaTx, tenantId: string, bookId: string, journal: Prisma.ErpJournalWhereInput, line: Prisma.ErpJournalLineWhereInput = {},
): Promise<Map<string, Sums>> {
    const groups = await db.erpJournalLine.groupBy({
        by: ['accountId'], where: { tenantId, bookId, ...line, journal: { bookId, status: 'POSTED', ...journal } },
        _sum: { debitMinor: true, creditMinor: true }, orderBy: { accountId: 'asc' },
    });
    return new Map(groups.map((g) => [g.accountId, { debit: BigInt(g._sum.debitMinor ?? 0), credit: BigInt(g._sum.creditMinor ?? 0) }]));
}

/** A close entry of one kind, and any entry that reverses one. */
function closeEntries(documentType: string): Prisma.ErpJournalWhereInput {
    const source = { is: { sourceSystem: ERP_CLOSE_SOURCE_SYSTEM, documentType } };
    return { OR: [{ source }, { reverses: { is: { source } } }] };
}
const TRANSFER = closeEntries(ERP_CLOSING_TRANSFER_DOCUMENT);
const REMEASUREMENT = closeEntries('FX_REMEASUREMENT');

function lesser(a: bigint, b: bigint): bigint {
    return a < b ? a : b;
}

/** The book's accounts with the year's sums, and whether earlier entries were kept in another currency. */
async function readLedgerYear(db: PrismaTx, tenantId: string, bookId: string, year: number) {
    const currency = currencyOfYear(year);
    const start = dayAsDate(`${year}-01-01`);
    const inYear = { gte: start, lte: dayAsDate(`${year}-12-31`) };
    const chart = await db.erpAccount.findMany({
        where: { tenantId, bookId, kind: 'POSTING' }, select: { id: true, code: true, label: true, statementLine: true }, orderBy: { code: 'asc' }, take: STATEMENT_ACCOUNTS_MAX + 1,
    });
    if (chart.length > STATEMENT_ACCOUNTS_MAX) throw new ConflictError('The chart has more accounts than one set of statements reads.', { reason: 'ERP_STATEMENTS_TOO_LARGE' });
    const cash = chart.filter((a) => isCashLine(a.statementLine)).map((a) => a.id);
    // An opening entered this year and taken back is no opening and no movement.
    const openings: Prisma.ErpJournalWhereInput = { OR: [{ kind: 'OPENING' }, { reverses: { is: { kind: 'OPENING', entryDate: inYear } } }] };
    const own: Prisma.ErpJournalWhereInput = { currency, entryDate: inYear, NOT: openings };
    const before = await sums(db, tenantId, bookId, { currency, entryDate: { lt: start } });
    const opened = await sums(db, tenantId, bookId, { currency, entryDate: inYear, ...openings });
    const within = await sums(db, tenantId, bookId, own);
    const transferred = await sums(db, tenantId, bookId, { ...own, ...TRANSFER });
    const withCash: Prisma.ErpJournalWhereInput = { ...own, lines: { some: { accountId: { in: cash } } } };
    const notCash: Prisma.ErpJournalLineWhereInput = { accountId: { notIn: cash } };
    const beside = cash.length === 0 ? new Map<string, Sums>() : await sums(db, tenantId, bookId, withCash, notCash);
    const exchange = cash.length === 0 ? new Map<string, Sums>() : await sums(db, tenantId, bookId, { ...withCash, ...REMEASUREMENT }, notCash);
    const accounts: StatementAccountInput[] = [];
    for (const a of chart) {
        const [b, o, w] = [before.get(a.id), opened.get(a.id), within.get(a.id)];
        if (!b && !o && !w) continue;
        const t = transferred.get(a.id) ?? NONE;
        const c = beside.get(a.id) ?? NONE;
        const x = exchange.get(a.id) ?? NONE;
        accounts.push({
            accountId: a.id, code: a.code, label: a.label, statementLine: a.statementLine,
            openingMinor: (b ?? NONE).debit - (b ?? NONE).credit + (o ?? NONE).debit - (o ?? NONE).credit,
            debitMinor: (w ?? NONE).debit, creditMinor: (w ?? NONE).credit, transferMinor: t.debit - t.credit,
            transferUndoneMinor: lesser(t.debit, t.credit), cashReceiptMinor: c.credit - x.credit, cashPaymentMinor: c.debit - x.debit,
            exchangeReceiptMinor: x.credit, exchangePaymentMinor: x.debit,
        });
    }
    const otherCurrency = await db.erpJournal.findFirst({
        where: { tenantId, bookId, status: 'POSTED', entryDate: { lt: start }, currency: { not: currency } }, select: { id: true },
    });
    const carried = otherCurrency === null || await db.erpJournal.count({
        where: { tenantId, bookId, status: 'POSTED', kind: 'OPENING', currency, entryDate: { lte: inYear.lte }, reversals: { none: { status: 'POSTED' } } }, take: 1,
    }) > 0;
    return { currency, accounts, carried };
}

/** The mapping in force per account code: the latest revision counts. */
export async function readMappingsInTx(db: PrismaTx, tenantId: string, bookId: string) {
    const rows = await db.erpStatementMapping.findMany({
        where: { tenantId, bookId }, orderBy: [{ accountCode: 'asc' }, { revision: 'desc' }], distinct: ['accountCode'],
        select: { accountCode: true, revision: true, cashFlowLine: true, equityColumn: true, createdByUserId: true, createdAt: true }, take: MAPPING_ROWS_MAX,
    });
    return new Map(rows.map((r) => [r.accountCode, r]));
}

interface PriorYear { readonly prior: PriorFigures | null; readonly toCorrect: boolean }

/** The prior year as approved in ERP, else as filed elsewhere and entered here. */
async function readPriorYear(db: PrismaTx, tenantId: string, bookId: string, year: number): Promise<PriorYear> {
    const set = await db.erpStatementSet.findFirst({
        where: { tenantId, bookId, fiscalYear: year - 1, statementBasis: 'FINAL', setStatus: 'APPROVED' },
        select: { id: true, contentHash: true, currency: true, statementsJson: true, correctionRequiredAt: true },
    });
    if (set) {
        return {
            prior: {
                source: 'STATEMENTS', sourceId: set.id, sourceHash: set.contentHash, fiscalYear: year - 1, currency: set.currency as StatementCurrency, statedIn: 'EXACT',
                leaves: storedLeaves(set.statementsJson as unknown as StoredStatements),
            },
            toCorrect: set.correctionRequiredAt !== null,
        };
    }
    const filed = await db.erpStatementComparative.findFirst({
        where: { tenantId, bookId, fiscalYear: year - 1, comparativeStatus: 'APPROVED' }, select: { id: true, contentHash: true, sourceCurrency: true, linesJson: true },
    });
    if (!filed) return { prior: null, toCorrect: false };
    const figures = filed.linesJson as unknown as FiledFigures;
    return {
        prior: {
            source: 'FILED_FIGURES', sourceId: filed.id, sourceHash: filed.contentHash, fiscalYear: year - 1, currency: filed.sourceCurrency as StatementCurrency,
            statedIn: figures.statedIn, leaves: new Map(figures.lines.map((l) => [l.line, BigInt(l.minor)])),
        },
        toCorrect: false,
    };
}

/**
 * Whether the year's months are closed far enough: every month locked (or
 * closed with nothing in it) for final statements; every month that holds
 * anything frozen, and still saying what was frozen, for provisional ones.
 * A company that starts during the year has no entries before the book's
 * first period, and that period can never be preceded by another, so an empty
 * month before it counts as closed. A year that ends before the first period
 * was not kept here, so all of its months are named.
 */
function monthsCheck(closes: readonly MonthClose[], basis: StatementBasis, firstPeriod: string | null): StatementCheck {
    const startsHere = firstPeriod !== null && closes.some((m) => m.periodCode === firstPeriod);
    const short = closes.filter((m) => {
        if (startsHere && m.periodStatus === 'NOT_OPENED' && !m.hasPostings && m.periodCode < firstPeriod) return false;
        if (m.periodStatus === 'CLOSED') return m.closeStatus !== 'LOCKED' && m.hasPostings;
        if (basis === 'FINAL') return true;
        return m.hasPostings && !(m.closeStatus === 'PROVISIONAL' && m.current);
    });
    const none = basis === 'PROVISIONAL' && !closes.some((m) => m.closeStatus === 'PROVISIONAL' || m.periodStatus === 'CLOSED');
    return { check: 'MONTHS', passes: short.length === 0 && !none, about: none ? closes.map((m) => m.periodCode) : short.map((m) => m.periodCode) };
}

export interface StatementSource {
    readonly currency: StatementCurrency;
    readonly inputHash: string;
    readonly closeRunIds: readonly string[];
    readonly content: StatementContent;
}

/** Reads and builds a year. The caller holds the book's lock when it acts on the answer. */
export async function readStatementSourceInTx(
    db: PrismaTx, ctx: RequestContext, bookId: string, year: number, basis: StatementBasis, profileHash: string,
): Promise<StatementSource> {
    const { tenantId } = ctx;
    const { currency, accounts, carried } = await readLedgerYear(db, tenantId, bookId, year);
    const mappings = await readMappingsInTx(db, tenantId, bookId);
    const { prior, toCorrect } = await readPriorYear(db, tenantId, bookId, year);
    const closes = await readYearClosesInTx(db, tenantId, bookId, year);
    const first = await db.erpFiscalPeriod.findFirst({ where: { tenantId, bookId }, orderBy: { startsOn: 'asc' }, select: { periodCode: true } });
    const used = accounts.flatMap((a) => {
        const m = mappings.get(a.code);
        return m ? [[a.code, { cashFlowLine: m.cashFlowLine, equityColumn: m.equityColumn }] as [string, StatementOverride]] : [];
    });
    const outside: StatementCheck[] = [
        monthsCheck(closes, basis, first?.periodCode ?? null),
        { check: 'OPENING_CURRENCY', passes: carried },
        ...(toCorrect ? [{ check: 'PRIOR_YEAR', passes: false, about: [String(year - 1)] } as const] : []),
    ];
    return {
        currency, closeRunIds: closes.flatMap((m) => (m.runId ? [m.runId] : [])),
        inputHash: contentHashOf({
            catalogue: STATEMENT_CATALOGUE_VERSION, year, basis, currency, profileHash, carried, toCorrect,
            accounts: accounts.map((a) => [
                a.code, a.statementLine, a.openingMinor.toString(), a.debitMinor.toString(), a.creditMinor.toString(), a.transferMinor.toString(),
                a.cashReceiptMinor.toString(), a.cashPaymentMinor.toString(),
                (a.transferUndoneMinor ?? BigInt(0)).toString(), (a.exchangeReceiptMinor ?? BigInt(0)).toString(), (a.exchangePaymentMinor ?? BigInt(0)).toString(),
            ]),
            mappings: used, prior: prior ? [prior.source, prior.sourceId, prior.sourceHash] : null,
            // A month locked on the very snapshot it was frozen on changes no figure.
            months: closes.map((m) => [m.periodCode, m.frozenHash, basis === 'FINAL' ? m.periodStatus : m.current, m.hasPostings]),
        }),
        content: statementContent(buildStatements(accounts, new Map(used)), prior, currency, accounts.length, outside),
    };
}
