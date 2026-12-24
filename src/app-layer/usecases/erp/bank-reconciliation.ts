/**
 * Tying the bank to the books (Inflect Business P20.3): one account's
 * statement against its ledger account, with every outstanding item named,
 * and the treasury's overview of a book.
 *
 * Everything is worked out from the statements, the transactions, the matches
 * and the posted lines on every read; no balance is stored. The day is the
 * last day of the statement chosen (the latest when none is), and each side
 * is read as it stood on that day: a match posted later, or undone later, is
 * outstanding or in the books accordingly.
 *
 * A foreign-currency account is reconciled in its own currency. With a
 * closing rate the report also shows what its balance is worth in the book's
 * currency against what the books carry: the unrealised exchange difference,
 * shown, never posted here.
 *
 * Reads only. Takes `erp.bank_view` beside `erp_accounting.view`.
 *
 * @module usecases/erp/bank-reconciliation
 */
import type { RequestContext } from '@/app-layer/types';
import { runInTenantContext, type PrismaTx } from '@/lib/db-context';
import { badRequest, notFound } from '@/lib/errors/types';
import { dateAsDay, dayAsDate, isCalendarDay, periodOfDay } from '@/lib/erp/books';
import { convertMinor, isRateText, minorAsText } from '@/lib/erp/ledger';
import { reconcile } from '@/lib/erp/bank-reconcile';
import { ERP_BANK_FEEDS_ACTIVE, ERP_BANK_MATCHING_ACTIVE } from '@/lib/erp/bank-brake';
import { bankAccountView, readBankAccount, readBankBook, type ErpBankAccountRow } from './bank-accounts';
import { movementSelect, movementViews, readStatementGaps } from './bank-statements';
import { getErpAging } from './open-items';
import { assertErpBank, isErpRecordId } from './policy';

/** The most outstanding items one report lists; the sums cover them all. */
export const ERP_RECONCILE_ITEMS_MAX = 200;

/** Every transaction of an account up to a day, with what the books had taken of it on that day. */
const IN_BOOKS = `
    SELECT m."id", m."bookingDay", m."signedMinor",
           coalesce(sum(mm."takenMinor") FILTER (WHERE k."journalId" IS NOT NULL AND k."entryDay" <= $3::date), 0)
         - coalesce(sum(mm."takenMinor") FILTER (WHERE k."matchStatus" = 'UNMATCHED' AND k."unmatchDay" <= $3::date), 0) AS "inBooks",
           bool_or(k."journalId" IS NOT NULL AND k."matchStatus" <> 'UNMATCHED' AND k."entryDay" > $3::date) AS "postedLater"
      FROM "ErpBankMovement" m
      LEFT JOIN "ErpBankMatchMovement" mm ON mm."movementId" = m."id" AND mm."tenantId" = m."tenantId"
      LEFT JOIN "ErpBankMatch" k ON k."id" = mm."matchId"
     WHERE m."tenantId" = $1 AND m."bankAccountId" = $2 AND m."bookingDay" <= $3::date AND m."duplicateOfMovementId" IS NULL
     GROUP BY m."id"`;

/** The ledger's side: posted lines on the account in the account's currency, those of bank matches apart. */
async function readLedgerSide(db: PrismaTx, ctx: RequestContext, account: ErpBankAccountRow, day: string, firstDay: string) {
    const rows = await db.$queryRawUnsafe<Array<{ total: bigint | null; book: bigint | null; opening: bigint | null; foreign: bigint }>>(
        `SELECT sum(x."signed") AS "total", sum(x."book") AS "book",
                sum(x."signed") FILTER (WHERE NOT x."ofBank" AND (x."kind" = 'OPENING' OR x."entryDate" < $4::date)) AS "opening",
                count(*) FILTER (WHERE x."lineCurrency" <> $5) AS "foreign"
           FROM (
                SELECT l."lineCurrency", j."kind"::text AS "kind", j."entryDate", l."debitMinor" - l."creditMinor" AS "book",
                       CASE WHEN l."lineCurrency" <> $5 THEN 0 WHEN l."debitMinor" > 0 THEN l."amountMinor" ELSE -l."amountMinor" END AS "signed",
                       s."sourceSystem" = 'ERP_BANK' OR coalesce(rs."sourceSystem", '') = 'ERP_BANK' AS "ofBank"
                  FROM "ErpJournalLine" l
                  JOIN "ErpJournal" j ON j."id" = l."journalId" AND j."status" = 'POSTED'
                  JOIN "ErpSourceEvent" s ON s."journalId" = j."id"
                  LEFT JOIN "ErpSourceEvent" rs ON rs."journalId" = j."reversesJournalId"
                 WHERE l."tenantId" = $1 AND l."accountId" = $2 AND j."entryDate" <= $3::date) x`,
        ctx.tenantId, account.ledgerAccountId, day, firstDay, account.currency,
    );
    const r = rows[0];
    return { ledgerMinor: Number(r?.total ?? 0), bookMinor: Number(r?.book ?? 0), ledgerOpeningMinor: Number(r?.opening ?? 0), foreignLines: Number(r?.foreign ?? 0) };
}

/** Entries on the ledger account that came from no bank transaction, after the opening. */
async function readOnlyInBooks(db: PrismaTx, ctx: RequestContext, account: ErpBankAccountRow, day: string, firstDay: string) {
    const rows = await db.erpJournalLine.findMany({
        where: {
            tenantId: ctx.tenantId, accountId: account.ledgerAccountId, lineCurrency: account.currency,
            journal: {
                status: 'POSTED', kind: { not: 'OPENING' }, entryDate: { gte: dayAsDate(firstDay), lte: dayAsDate(day) }, source: { isNot: { sourceSystem: 'ERP_BANK' } },
                OR: [{ reversesJournalId: null }, { reverses: { source: { isNot: { sourceSystem: 'ERP_BANK' } } } }],
            },
        },
        select: { id: true, debitMinor: true, amountMinor: true, documentRef: true, journal: { select: { id: true, number: true, entryDate: true } } },
        orderBy: [{ journal: { entryDate: 'asc' } }, { id: 'asc' }], take: ERP_RECONCILE_ITEMS_MAX,
    });
    return rows.map((l) => ({
        lineId: l.id, journalId: l.journal.id, journalNumber: l.journal.number, entryDay: dateAsDay(l.journal.entryDate), documentRef: l.documentRef,
        amount: minorAsText(l.debitMinor > 0 ? l.amountMinor : -l.amountMinor),
    }));
}

export interface ErpBankReconciliationQuery {
    /** The statement to tie; the latest when not named. */
    statementId?: string;
    /** Book-currency units per unit of the account's currency on the day, for a foreign account. */
    closingRate?: string;
}

export async function reconcileAccount(db: PrismaTx, ctx: RequestContext, account: ErpBankAccountRow, query: ErpBankReconciliationQuery, listItems: boolean) {
    const select = { id: true, periodFrom: true, periodTo: true, openingMinor: true, closingMinor: true } as const;
    const where = { tenantId: ctx.tenantId, bankAccountId: account.id };
    const [statement, first] = await Promise.all([
        query.statementId
            ? db.erpBankStatement.findFirst({ where: { ...where, id: query.statementId }, select })
            : db.erpBankStatement.findFirst({ where, select, orderBy: [{ periodTo: 'desc' }, { createdAt: 'desc' }, { id: 'desc' }] }),
        db.erpBankStatement.findFirst({ where, select, orderBy: [{ periodFrom: 'asc' }, { createdAt: 'asc' }, { id: 'asc' }] }),
    ]);
    if (query.statementId && !statement) throw notFound('Bank statement not found.');
    const day = statement ? dateAsDay(statement.periodTo) : new Date().toISOString().slice(0, 10);
    const firstDay = first ? dateAsDay(first.periodFrom) : day;
    const [ledger, sums, review, gaps] = await Promise.all([
        readLedgerSide(db, ctx, account, day, firstDay),
        db.$queryRawUnsafe<Array<{ moved: bigint | null; inBooks: bigint | null; open: bigint }>>(
            `SELECT sum(x."signedMinor") AS "moved", sum(x."inBooks") AS "inBooks", count(*) FILTER (WHERE x."signedMinor" <> x."inBooks") AS "open" FROM (${IN_BOOKS}) x`,
            ctx.tenantId, account.id, day,
        ),
        db.erpBankStatementLine.count({ where: { ...where, lineState: 'REVIEW', identityDecision: null, bookingDay: { lte: dayAsDate(day) } } }),
        readStatementGaps(db, ctx, account.id, day),
    ]);
    const facts = {
        bankClosingMinor: statement?.closingMinor ?? null, firstOpeningMinor: first?.openingMinor ?? 0, movementsMinor: Number(sums[0]?.moved ?? 0), inBooksMinor: Number(sums[0]?.inBooks ?? 0),
        ledgerMinor: ledger.ledgerMinor, ledgerOpeningMinor: ledger.ledgerOpeningMinor, linesInReview: review, otherCurrencyLines: ledger.foreignLines,
    };
    const r = reconcile(facts);
    const outstandingCount = Number(sums[0]?.open ?? 0);
    let outstanding: Array<Awaited<ReturnType<typeof movementViews>>[number] & { outstanding: string; postedLater: boolean }> = [];
    if (listItems && outstandingCount > 0) {
        const open = await db.$queryRawUnsafe<Array<{ id: string; outstanding: bigint; postedLater: boolean | null }>>(
            `SELECT x."id", x."signedMinor" - x."inBooks" AS "outstanding", x."postedLater" FROM (${IN_BOOKS}) x WHERE x."signedMinor" <> x."inBooks" ORDER BY x."bookingDay", x."id" LIMIT ${ERP_RECONCILE_ITEMS_MAX}`,
            ctx.tenantId, account.id, day,
        );
        const rows = await db.erpBankMovement.findMany({ where: { tenantId: ctx.tenantId, id: { in: open.map((o) => o.id) } }, select: movementSelect, take: open.length });
        const byId = new Map((await movementViews(db, ctx, rows)).map((v) => [v.id, v]));
        outstanding = open.flatMap((o) => {
            const v = byId.get(o.id);
            return v ? [{ ...v, outstanding: minorAsText(Number(o.outstanding)), postedLater: o.postedLater === true }] : [];
        });
    }
    return { statement, day, firstDay, ledger, r, gaps, review, outstanding, outstandingCount };
}

/** One bank account tied to its ledger account on a statement's last day. */
export async function getErpBankReconciliation(ctx: RequestContext, bankAccountId: string, query: ErpBankReconciliationQuery = {}) {
    await assertErpBank(ctx, 'view', 'ErpBankAccount', bankAccountId);
    if (query.statementId !== undefined && !isErpRecordId(query.statementId)) throw notFound('Bank statement not found.');
    if (query.closingRate !== undefined && !isRateText(query.closingRate)) throw badRequest('A rate is positive decimal text with at most nine decimals.', { reason: 'ERP_FIELD_INVALID', field: 'closingRate' });
    return runInTenantContext(ctx, async (db) => {
        const account = await readBankAccount(db, ctx, bankAccountId);
        const ledgerAccount = await db.erpAccount.findFirst({ where: { id: account.ledgerAccountId, tenantId: ctx.tenantId }, select: { code: true, label: true } });
        const x = await reconcileAccount(db, ctx, account, query, true);
        const period = await db.erpFiscalPeriod.findFirst({ where: { tenantId: ctx.tenantId, bookId: account.bookId, periodCode: periodOfDay(x.day) }, select: { currency: true } });
        const bookCurrency = period?.currency ?? null;
        const foreign = bookCurrency !== null && bookCurrency !== account.currency;
        const worth = foreign && query.closingRate ? Math.sign(x.ledger.ledgerMinor) * convertMinor(Math.abs(x.ledger.ledgerMinor), query.closingRate) : null;
        return {
            account: bankAccountView(account, ledgerAccount), asOfDay: x.day, state: x.r.state,
            statement: x.statement ? { id: x.statement.id, periodFrom: dateAsDay(x.statement.periodFrom), periodTo: dateAsDay(x.statement.periodTo), closing: minorAsText(x.statement.closingMinor) } : null,
            ledgerBalance: minorAsText(x.ledger.ledgerMinor), difference: minorAsText(x.r.differenceMinor),
            explained: {
                startingDifference: minorAsText(x.r.startingDifferenceMinor), unmatched: minorAsText(x.r.unmatchedMinor), onlyInBooks: minorAsText(x.r.onlyInBooksMinor),
            },
            unexplained: minorAsText(x.r.unexplainedMinor),
            outstanding: x.outstanding, outstandingCount: x.outstandingCount, outstandingTruncated: x.outstandingCount > x.outstanding.length,
            onlyInBooks: x.r.onlyInBooksMinor === 0 && x.r.state === 'RECONCILED' ? [] : await readOnlyInBooks(db, ctx, account, x.day, x.firstDay),
            linesInReview: x.review, otherCurrencyLines: x.ledger.foreignLines,
            gaps: x.gaps.map((g) => ({ fromDay: g.fromDay, toDay: g.toDay, difference: minorAsText(g.differenceMinor) })),
            /** For an account in another currency than the book's: what the books carry it at, and what it is worth. */
            exchange: foreign ? {
                bookCurrency, bookValue: minorAsText(x.ledger.bookMinor), closingRate: query.closingRate ?? null, valueAtRate: worth === null ? null : minorAsText(worth),
                difference: worth === null ? null : minorAsText(worth - x.ledger.bookMinor),
            } : null,
        };
    });
}
export type ErpBankReconciliationView = Awaited<ReturnType<typeof getErpBankReconciliation>>;

/** The overdue columns of an aging row. */
const OVERDUE = ['DAYS_1_30', 'DAYS_31_60', 'DAYS_61_90', 'OVER_90'] as const;

/**
 * What the treasury looks at first: each bank account with its state, what is
 * unmatched, what waits for somebody, how fresh each feed is, and what
 * customers and suppliers are overdue on. Per currency, never converted.
 */
export async function getErpBankOverview(ctx: RequestContext, bookId: string, query: { asOfDay?: string } = {}) {
    await assertErpBank(ctx, 'view', 'ErpBook', bookId);
    if (query.asOfDay !== undefined && !isCalendarDay(query.asOfDay)) throw badRequest('A day is YYYY-MM-DD.', { reason: 'ERP_FIELD_INVALID', field: 'asOfDay' });
    const asOfDay = query.asOfDay ?? new Date().toISOString().slice(0, 10);
    const bank = await runInTenantContext(ctx, async (db) => {
        await readBankBook(db, ctx, bookId);
        const accounts = await db.erpBankAccount.findMany({
            where: { tenantId: ctx.tenantId, bookId, accountStatus: 'ACTIVE' },
            select: { id: true, bookId: true, accountLabel: true, identifierKind: true, bankIdentifierTail: true, currency: true, ledgerAccountId: true, accountStatus: true, closedAt: true, closedByUserId: true, version: true, createdAt: true },
            orderBy: [{ accountLabel: 'asc' }, { id: 'asc' }], take: 50,
        });
        const [feeds, waiting] = await Promise.all([
            db.erpBankFeedConnection.findMany({ where: { tenantId: ctx.tenantId, bookId, revokedAt: null }, select: { id: true, bankAccountId: true, lastSuccessAt: true, lastSyncOutcome: true, gapCheckpointId: true, pausedAt: true, consentExpiresOn: true }, take: 50 }),
            db.erpBankMatch.groupBy({ by: ['matchStatus'], where: { tenantId: ctx.tenantId, bookId, matchStatus: { in: ['PROPOSED', 'UNMATCH_REQUESTED'] } }, _count: { _all: true }, orderBy: { matchStatus: 'asc' } }),
        ]);
        const feedOf = new Map(feeds.map((f) => [f.bankAccountId, f]));
        const rows = [];
        for (const a of accounts) { // guardrail-allow: n+1 — a few sums per live bank account; a book keeps at most 50 (ERP_BANK_ACCOUNTS_MAX).
            const x = await reconcileAccount(db, ctx, a, {}, false);
            const feed = feedOf.get(a.id);
            rows.push({
                account: bankAccountView(a), state: x.r.state, asOfDay: x.statement ? x.day : null, bankBalance: x.statement ? minorAsText(x.statement.closingMinor) : null,
                ledgerBalance: minorAsText(x.ledger.ledgerMinor), unmatched: minorAsText(x.r.unmatchedMinor), unmatchedCount: x.outstandingCount, linesInReview: x.review, gapCount: x.gaps.length,
                feed: feed ? { id: feed.id, lastSuccessAt: feed.lastSuccessAt, lastOutcome: feed.lastSyncOutcome, gapOpen: feed.gapCheckpointId !== null, paused: feed.pausedAt !== null, consentExpiresOn: dateAsDay(feed.consentExpiresOn) } : null,
            });
        }
        const count = (s: string) => waiting.find((g) => g.matchStatus === s)?._count._all ?? 0;
        return { accounts: rows, matchesToDecide: count('PROPOSED'), unmatchesToDecide: count('UNMATCH_REQUESTED') };
    });
    const [customers, suppliers] = await Promise.all([getErpAging(ctx, bookId, { counterparty: 'CUSTOMER', asOfDay }), getErpAging(ctx, bookId, { counterparty: 'SUPPLIER', asOfDay })]);
    const overdue = (aging: Awaited<ReturnType<typeof getErpAging>>) => {
        const by = new Map<string, number>();
        for (const row of aging.rows) {
            const minor = OVERDUE.reduce((n, b) => n + Math.round(Number(row.buckets[b]) * 100), 0);
            if (minor !== 0) by.set(row.currency, (by.get(row.currency) ?? 0) + minor);
        }
        return [...by.entries()].sort(([a], [b]) => (a < b ? -1 : 1)).map(([currency, minor]) => ({ currency, amount: minorAsText(minor), counterparties: aging.rows.filter((r) => r.currency === currency && OVERDUE.some((b) => r.buckets[b] !== '0.00')).length }));
    };
    return { bookId, asOfDay, feedsActive: ERP_BANK_FEEDS_ACTIVE, matchingActive: ERP_BANK_MATCHING_ACTIVE, ...bank, overdue: { customers: overdue(customers), suppliers: overdue(suppliers) } };
}
export type ErpBankOverviewView = Awaited<ReturnType<typeof getErpBankOverview>>;
