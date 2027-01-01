/**
 * The general ledger's reports: trial balance, account ledger and turnover,
 * the trace of a posted line to its source, and the subledger reconciliation
 * (Inflect Business P15.3).
 *
 * Every figure is read from POSTED journal lines, never from a stored total,
 * so there is no read model to drift and none to rebuild: the recovery is to
 * pause posting (`lib/erp/posting-brake.ts`) and read again. A line's amount
 * is in its journal's currency (the period's), so every report is per
 * currency and never adds a BGN period to a EUR one.
 *
 * Reads only: each asks `erp_accounting.view` and touches nothing.
 *
 * @module usecases/erp/ledger-reports
 */
import type { Prisma } from '@prisma/client';
import type { RequestContext } from '@/app-layer/types';
import { runInTenantContext, type PrismaTx } from '@/lib/db-context';
import { badRequest, notFound } from '@/lib/errors/types';
import { dateAsDay, dayAsDate, isPeriodCode, periodBounds } from '@/lib/erp/books';
import { minorAsText } from '@/lib/erp/ledger';
import { ERP_POSTING_ACTIVE } from '@/lib/erp/posting-brake';
import { assertErp, erpPageSize, isErpRecordId } from './policy';

/** At most this many accounts in one trial balance (a chart is far smaller). */
export const ERP_TRIAL_BALANCE_MAX_ACCOUNTS = 2000;

interface Window {
    from: string;
    to: string;
    startsOn: string;
    endsOn: string;
}

interface Sums {
    debitMinor: number;
    creditMinor: number;
}

const ZERO: Sums = { debitMinor: 0, creditMinor: 0 };

function add(a: Sums, b: Sums): Sums {
    return { debitMinor: a.debitMinor + b.debitMinor, creditMinor: a.creditMinor + b.creditMinor };
}

/** A balance shown on its side: debit when the debits are larger. */
function sided(s: Sums) {
    const net = s.debitMinor - s.creditMinor;
    return {
        debit: minorAsText(s.debitMinor), credit: minorAsText(s.creditMinor),
        balanceDebit: minorAsText(net > 0 ? net : 0), balanceCredit: minorAsText(net < 0 ? -net : 0), netMinor: net,
    };
}

function invalid(field: string, message: string): never {
    throw badRequest(message, { reason: 'ERP_FIELD_INVALID', field });
}

async function readBook(db: PrismaTx, ctx: RequestContext, bookId: string) {
    if (!isErpRecordId(bookId)) throw notFound('Book not found.');
    const book = await db.erpBook.findFirst({ where: { id: bookId, tenantId: ctx.tenantId }, select: { id: true, code: true } });
    if (!book) throw notFound('Book not found.');
    return book;
}

/**
 * The window a report covers: the named periods, else the book's first to
 * its last. A book with no period yet covers nothing, and says so.
 */
async function windowOf(db: PrismaTx, ctx: RequestContext, bookId: string, from?: string, to?: string): Promise<Window | null> {
    if (from !== undefined && !isPeriodCode(from)) invalid('from', 'A period is YYYY-MM.');
    if (to !== undefined && !isPeriodCode(to)) invalid('to', 'A period is YYYY-MM.');
    const edges = await db.erpFiscalPeriod.findMany({
        where: { tenantId: ctx.tenantId, bookId }, select: { periodCode: true }, orderBy: { startsOn: 'asc' }, take: 1,
    });
    const last = await db.erpFiscalPeriod.findFirst({
        where: { tenantId: ctx.tenantId, bookId }, select: { periodCode: true }, orderBy: { startsOn: 'desc' },
    });
    if (edges.length === 0 || !last) return null;
    const f = from ?? edges[0].periodCode;
    const t = to ?? last.periodCode;
    if (f > t) invalid('from', 'The first period comes after the last.');
    return { from: f, to: t, startsOn: periodBounds(f).startsOn, endsOn: periodBounds(t).endsOn };
}

/** The currencies posted journals of the book are kept in, up to a day. */
async function currenciesOf(db: PrismaTx, ctx: RequestContext, bookId: string, endsOn: string): Promise<string[]> {
    const groups = await db.erpJournal.groupBy({
        by: ['currency'],
        where: { tenantId: ctx.tenantId, bookId, status: 'POSTED', entryDate: { lte: dayAsDate(endsOn) } },
        orderBy: { currency: 'asc' },
    });
    return groups.map((g) => g.currency);
}

/** Debit and credit sums per account of posted lines matching `journal`. */
async function sumsByAccount(
    db: PrismaTx,
    ctx: RequestContext,
    bookId: string,
    journal: Prisma.ErpJournalWhereInput,
    extra: Prisma.ErpJournalLineWhereInput = {},
): Promise<Map<string, Sums>> {
    const groups = await db.erpJournalLine.groupBy({
        by: ['accountId'],
        where: { tenantId: ctx.tenantId, bookId, ...extra, journal: { bookId, status: 'POSTED', ...journal } },
        _sum: { debitMinor: true, creditMinor: true },
        orderBy: { accountId: 'asc' },
    });
    return new Map(groups.map((g) => [g.accountId, { debitMinor: g._sum.debitMinor ?? 0, creditMinor: g._sum.creditMinor ?? 0 }]));
}

// ─── Trial balance ────────────────────────────────────────────────────────

export interface ErpTrialBalanceQuery {
    from?: string;
    to?: string;
}

/**
 * The trial balance of a book over a window of periods, per currency: each
 * account's balance brought forward, its turnover in the window and its
 * closing balance, with totals that must agree on both sides.
 */
export async function getErpTrialBalance(ctx: RequestContext, bookId: string, query: ErpTrialBalanceQuery = {}) {
    await assertErp(ctx, 'view', 'ErpBook', bookId);
    return runInTenantContext(ctx, async (db) => {
        const book = await readBook(db, ctx, bookId);
        const window = await windowOf(db, ctx, bookId, query.from, query.to);
        if (!window) return { bookId: book.id, window: null, currencies: [], postingActive: ERP_POSTING_ACTIVE };
        const currencies = await currenciesOf(db, ctx, bookId, window.endsOn);
        const chartRows = await db.erpAccount.findMany({
            where: { tenantId: ctx.tenantId, bookId },
            select: { id: true, code: true, label: true, nature: true, controlKind: true, statementLine: true },
            orderBy: { code: 'asc' },
            take: ERP_TRIAL_BALANCE_MAX_ACCOUNTS + 1,
        });
        if (chartRows.length > ERP_TRIAL_BALANCE_MAX_ACCOUNTS) {
            throw badRequest('Too many accounts for one trial balance.', { reason: 'ERP_REPORT_TOO_LARGE' });
        }
        const out = [];
        for (const currency of currencies) { // guardrail-allow: n+1 — two grouped sums per currency; a book holds at most BGN and EUR (the 2026 changeover).
            const before = await sumsByAccount(db, ctx, bookId, { currency, entryDate: { lt: dayAsDate(window.startsOn) } });
            const within = await sumsByAccount(db, ctx, bookId, {
                currency, entryDate: { gte: dayAsDate(window.startsOn), lte: dayAsDate(window.endsOn) },
            });
            const accounts = chartRows.filter((a) => before.has(a.id) || within.has(a.id));
            let totalOpening = ZERO;
            let totalTurnover = ZERO;
            const rows = accounts.map((a) => {
                const opening = before.get(a.id) ?? ZERO;
                const turnover = within.get(a.id) ?? ZERO;
                totalOpening = add(totalOpening, opening);
                totalTurnover = add(totalTurnover, turnover);
                const o = sided(opening);
                const c = sided(add(opening, turnover));
                return {
                    accountId: a.id, code: a.code, label: a.label, nature: a.nature, controlKind: a.controlKind,
                    statementLine: a.statementLine,
                    openingDebit: o.balanceDebit, openingCredit: o.balanceCredit,
                    debit: minorAsText(turnover.debitMinor), credit: minorAsText(turnover.creditMinor),
                    closingDebit: c.balanceDebit, closingCredit: c.balanceCredit,
                };
            });
            const closing = rows.reduce(
                (s, r) => ({ debitMinor: s.debitMinor + toMinor(r.closingDebit), creditMinor: s.creditMinor + toMinor(r.closingCredit) }),
                ZERO,
            );
            out.push({
                currency,
                rows,
                totals: {
                    debit: minorAsText(totalTurnover.debitMinor), credit: minorAsText(totalTurnover.creditMinor),
                    openingDebit: minorAsText(totalOpening.debitMinor), openingCredit: minorAsText(totalOpening.creditMinor),
                    closingDebit: minorAsText(closing.debitMinor), closingCredit: minorAsText(closing.creditMinor),
                },
                balanced: totalTurnover.debitMinor === totalTurnover.creditMinor
                    && totalOpening.debitMinor === totalOpening.creditMinor
                    && closing.debitMinor === closing.creditMinor,
            });
        }
        return { bookId: book.id, window: { from: window.from, to: window.to }, currencies: out, postingActive: ERP_POSTING_ACTIVE };
    });
}

function toMinor(text: string): number {
    const [whole, cents] = text.split('.');
    return Number(whole) * 100 + Number(cents);
}

// ─── Account ledger and turnover ──────────────────────────────────────────

export interface ErpAccountLedgerQuery {
    from?: string;
    to?: string;
    limit?: number;
    cursor?: string;
}

const ledgerLineSelect = {
    id: true, lineNo: true, debitMinor: true, creditMinor: true, amountMinor: true, lineCurrency: true, rate: true,
    counterpartyKind: true, customerId: true, supplierId: true, documentRef: true, memo: true,
    journal: {
        select: {
            id: true, number: true, kind: true, entryDate: true, documentDate: true, currency: true, memo: true,
            reversesJournalId: true, correctsJournalId: true,
            source: { select: { sourceSystem: true, documentType: true, sourceId: true, revision: true, effectType: true } },
        },
    },
} satisfies Prisma.ErpJournalLineSelect;

type LedgerLineRow = Prisma.ErpJournalLineGetPayload<{ select: typeof ledgerLineSelect }>;

/** Lines strictly before a line in ledger order (entry day, journal number, line). */
function beforeLine(row: { entryDate: Date; number: number; lineNo: number }): Prisma.ErpJournalLineWhereInput {
    return {
        OR: [
            { journal: { entryDate: { lt: row.entryDate } } },
            { journal: { entryDate: row.entryDate, number: { lt: row.number } } },
            { journal: { entryDate: row.entryDate, number: row.number }, lineNo: { lt: row.lineNo } },
        ],
    };
}

/**
 * One account's posted lines over a window, in ledger order, a page at a
 * time, each with the running balance in its currency and the journal and
 * source it came from; with the balance brought forward and the window's
 * turnover per currency.
 */
export async function getErpAccountLedger(ctx: RequestContext, accountId: string, query: ErpAccountLedgerQuery = {}) {
    await assertErp(ctx, 'view', 'ErpAccount', accountId);
    if (!isErpRecordId(accountId)) throw notFound('Account not found.');
    const take = erpPageSize(query.limit);
    return runInTenantContext(ctx, async (db) => {
        const account = await db.erpAccount.findFirst({
            where: { id: accountId, tenantId: ctx.tenantId },
            select: { id: true, bookId: true, code: true, label: true, nature: true, controlKind: true },
        });
        if (!account) throw notFound('Account not found.');
        const window = await windowOf(db, ctx, account.bookId, query.from, query.to);
        if (!window) return { account, window: null, currencies: [], items: [], nextCursor: null };
        const inWindow = { gte: dayAsDate(window.startsOn), lte: dayAsDate(window.endsOn) };
        const base: Prisma.ErpJournalLineWhereInput = { tenantId: ctx.tenantId, bookId: account.bookId, accountId };

        const currencies = await currenciesOf(db, ctx, account.bookId, window.endsOn);
        const summary = [];
        const runFrom = new Map<string, number>();
        let after: { entryDate: Date; number: number; lineNo: number } | null = null;
        if (query.cursor) {
            if (!isErpRecordId(query.cursor)) invalid('cursor', 'Not a line id.');
            const c = await db.erpJournalLine.findFirst({
                where: { ...base, id: query.cursor, journal: { bookId: account.bookId, status: 'POSTED' } },
                select: { lineNo: true, journal: { select: { entryDate: true, number: true } } },
            });
            if (!c || c.journal.number === null) invalid('cursor', 'Not a line of this ledger.');
            after = { entryDate: c.journal.entryDate, number: c.journal.number, lineNo: c.lineNo };
        }
        for (const currency of currencies) { // guardrail-allow: n+1 — a few sums per currency; a book holds at most BGN and EUR (the 2026 changeover).
            const sum = async (journal: Prisma.ErpJournalWhereInput, extra: Prisma.ErpJournalLineWhereInput = {}) => {
                const a = await db.erpJournalLine.aggregate({
                    where: { ...base, ...extra, journal: { bookId: account.bookId, status: 'POSTED', currency, ...journal } },
                    _sum: { debitMinor: true, creditMinor: true },
                });
                return { debitMinor: a._sum.debitMinor ?? 0, creditMinor: a._sum.creditMinor ?? 0 };
            };
            const opening = await sum({ entryDate: { lt: dayAsDate(window.startsOn) } });
            const turnover = await sum({ entryDate: inWindow });
            if (opening.debitMinor === 0 && opening.creditMinor === 0 && turnover.debitMinor === 0 && turnover.creditMinor === 0) continue;
            const o = sided(opening);
            const c = sided(add(opening, turnover));
            summary.push({
                currency,
                openingDebit: o.balanceDebit, openingCredit: o.balanceCredit,
                debit: minorAsText(turnover.debitMinor), credit: minorAsText(turnover.creditMinor),
                closingDebit: c.balanceDebit, closingCredit: c.balanceCredit,
            });
            // The balance before this page: brought forward plus every line of
            // the window ahead of the cursor.
            let start = o.netMinor;
            if (after) {
                const ahead = await sum({ entryDate: inWindow }, { AND: [{ NOT: { id: query.cursor } }, beforeLine(after)] });
                const cursorLine = await sum({ entryDate: inWindow }, { id: query.cursor });
                start += ahead.debitMinor - ahead.creditMinor + cursorLine.debitMinor - cursorLine.creditMinor;
            }
            runFrom.set(currency, start);
        }

        const rows: LedgerLineRow[] = await db.erpJournalLine.findMany({
            where: {
                ...base,
                journal: { bookId: account.bookId, status: 'POSTED', entryDate: inWindow },
                ...(after ? { NOT: beforeLine(after), id: { not: query.cursor } } : {}),
            },
            select: ledgerLineSelect,
            orderBy: [{ journal: { entryDate: 'asc' } }, { journal: { number: 'asc' } }, { lineNo: 'asc' }],
            take: take + 1,
        });
        const page = rows.slice(0, take);
        const items = page.map((l) => {
            const running = (runFrom.get(l.journal.currency) ?? 0) + l.debitMinor - l.creditMinor;
            runFrom.set(l.journal.currency, running);
            return {
                lineId: l.id, lineNo: l.lineNo, journalId: l.journal.id, journalNumber: l.journal.number, kind: l.journal.kind,
                entryDate: dateAsDay(l.journal.entryDate), documentDate: dateAsDay(l.journal.documentDate),
                currency: l.journal.currency, debit: minorAsText(l.debitMinor), credit: minorAsText(l.creditMinor),
                balance: minorAsText(running), sourceAmount: minorAsText(l.amountMinor), sourceCurrency: l.lineCurrency,
                rate: l.rate, documentRef: l.documentRef, memo: l.memo ?? l.journal.memo,
                reversesJournalId: l.journal.reversesJournalId, correctsJournalId: l.journal.correctsJournalId,
                source: l.journal.source,
            };
        });
        return {
            account, window: { from: window.from, to: window.to }, currencies: summary, items,
            nextCursor: rows.length > take ? page[page.length - 1].id : null,
        };
    });
}

// ─── Drill-through ────────────────────────────────────────────────────────

/**
 * A posted or drafted line traced to everything it came from: its journal,
 * the source event that carried it (system, document, revision, effect and
 * the delivery's event id), the open item it made, the journal it reverses
 * or corrects and the reversal that undid it.
 */
export async function traceErpJournalLine(ctx: RequestContext, lineId: string) {
    await assertErp(ctx, 'view', 'ErpJournalLine', lineId);
    if (!isErpRecordId(lineId)) throw notFound('Line not found.');
    return runInTenantContext(ctx, async (db) => {
        const line = await db.erpJournalLine.findFirst({
            where: { id: lineId, tenantId: ctx.tenantId },
            select: {
                id: true, lineNo: true, debitMinor: true, creditMinor: true, amountMinor: true, lineCurrency: true, rate: true,
                counterpartyKind: true, customerId: true, supplierId: true, documentRef: true, memo: true,
                account: { select: { id: true, code: true, label: true, controlKind: true } },
                openItem: { select: { id: true, signedMinor: true, currency: true, documentRef: true } },
                journal: {
                    select: {
                        id: true, bookId: true, number: true, kind: true, status: true, entryDate: true, currency: true,
                        restricted: true, draftedByUserId: true, postedByUserId: true, approvedByUserId: true, postedAt: true,
                        reversesJournalId: true, correctsJournalId: true,
                        period: { select: { periodCode: true, status: true } },
                        source: {
                            select: {
                                eventId: true, sourceSystem: true, documentType: true, sourceId: true, revision: true,
                                effectType: true, subledger: true, payloadHash: true, createdAt: true,
                            },
                        },
                        reversals: { where: { status: { not: 'DISCARDED' } }, select: { id: true, number: true, status: true }, take: 1 },
                    },
                },
            },
        });
        if (!line) throw notFound('Line not found.');
        const j = line.journal;
        return {
            line: {
                id: line.id, lineNo: line.lineNo, debit: minorAsText(line.debitMinor), credit: minorAsText(line.creditMinor),
                currency: j.currency, sourceAmount: minorAsText(line.amountMinor), sourceCurrency: line.lineCurrency, rate: line.rate,
                counterpartyKind: line.counterpartyKind, customerId: line.customerId, supplierId: line.supplierId,
                documentRef: line.documentRef, memo: line.memo, account: line.account,
            },
            journal: {
                id: j.id, bookId: j.bookId, number: j.number, kind: j.kind, status: j.status, entryDate: dateAsDay(j.entryDate),
                periodCode: j.period.periodCode, periodStatus: j.period.status, restricted: j.restricted,
                draftedByUserId: j.draftedByUserId, postedByUserId: j.postedByUserId, approvedByUserId: j.approvedByUserId,
                postedAt: j.postedAt, reversesJournalId: j.reversesJournalId, correctsJournalId: j.correctsJournalId,
                reversedBy: j.reversals[0] ?? null,
            },
            source: j.source,
            openItem: line.openItem
                ? { id: line.openItem.id, amount: minorAsText(line.openItem.signedMinor), currency: line.openItem.currency, documentRef: line.openItem.documentRef }
                : null,
        };
    });
}

// ─── Subledger reconciliation ─────────────────────────────────────────────

/**
 * Whether the general ledger and the subledger agree: for every receivable
 * and payable control account, per currency and per source system, the net
 * of its posted lines against the sum of the open items those journals made.
 * A line on a control account that made no open item, or an open item of a
 * journal not posted, shows as a difference; nothing is netted across
 * currencies or sources.
 */
export async function getErpSubledgerReconciliation(ctx: RequestContext, bookId: string) {
    await assertErp(ctx, 'view', 'ErpBook', bookId);
    return runInTenantContext(ctx, async (db) => {
        const book = await readBook(db, ctx, bookId);
        const controls = await db.erpAccount.findMany({
            where: { tenantId: ctx.tenantId, bookId, controlKind: { in: ['RECEIVABLE', 'PAYABLE'] } },
            select: { id: true, code: true, label: true, controlKind: true },
            orderBy: { code: 'asc' },
            take: ERP_TRIAL_BALANCE_MAX_ACCOUNTS,
        });
        const ids = controls.map((a) => a.id);
        const currencies = await currenciesOf(db, ctx, bookId, '9999-12-31');
        const systems = (await db.erpSourceEvent.groupBy({
            by: ['sourceSystem'], where: { tenantId: ctx.tenantId, bookId }, orderBy: { sourceSystem: 'asc' },
        })).map((g) => g.sourceSystem);
        const rows = [];
        for (const currency of currencies) { // guardrail-allow: n+1 — two grouped sums per currency (at most BGN and EUR) and source system (the ledger's own three and ERP's document sources).
            for (const sourceSystem of systems) { // guardrail-allow: n+1 — see the loop above.
                const journal: Prisma.ErpJournalWhereInput = { currency, source: { is: { sourceSystem } } };
                const ledger = await sumsByAccount(db, ctx, bookId, journal, { accountId: { in: ids } });
                const items = await db.erpOpenItem.groupBy({
                    by: ['accountId'],
                    where: { tenantId: ctx.tenantId, bookId, accountId: { in: ids }, journal: { bookId, status: 'POSTED', ...journal } },
                    _sum: { signedMinor: true },
                    orderBy: { accountId: 'asc' },
                });
                const subledger = new Map(items.map((i) => [i.accountId, i._sum.signedMinor ?? 0]));
                for (const a of controls) {
                    const l = ledger.get(a.id);
                    const s = subledger.get(a.id);
                    if (l === undefined && s === undefined) continue;
                    const ledgerMinor = l ? l.debitMinor - l.creditMinor : 0;
                    const subledgerMinor = s ?? 0;
                    rows.push({
                        accountId: a.id, code: a.code, label: a.label, controlKind: a.controlKind, currency, sourceSystem,
                        ledger: minorAsText(ledgerMinor), subledger: minorAsText(subledgerMinor),
                        difference: minorAsText(ledgerMinor - subledgerMinor), agrees: ledgerMinor === subledgerMinor,
                    });
                }
            }
        }
        return { bookId: book.id, rows, agrees: rows.every((r) => r.agrees) };
    });
}
